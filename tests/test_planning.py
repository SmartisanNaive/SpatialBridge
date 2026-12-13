import csv
import hashlib
import io
import xml.etree.ElementTree as ET

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from spatialbridge.app import create_app
from spatialbridge.planning import Template, select_hinted_markers


TEMPLATE = b'''<ImagingSequence>
<ImageFile>board.png</ImageFile><Method>default.m</Method>
<TeachPoint>0,0;-100,200</TeachPoint>
<TeachPoint>50,0;0,200</TeachPoint>
<TeachPoint>0,50;-100,100</TeachPoint>
<ReferencePoint>0,0</ReferencePoint>
</ImagingSequence>'''
PAIRS = [[[0, 0], [10, 20]], [[50, 0], [60, 20]], [[0, 50], [10, 70]]]


def test_planning_round_trip(tmp_path):
    image = io.BytesIO()
    Image.new('L', (100, 100)).save(image, 'PNG')
    template = TEMPLATE.replace(b'</ImagingSequence>', b'''
    <Area Name="original" Type="0" Enabled="0"><Raster>20,12</Raster>
    <Method>target.m</Method><Point>1,1</Point><Point>8,9</Point></Area>
    </ImagingSequence>''')
    with TestClient(create_app(tmp_path)) as client:
        names = dict(pre='pre.png', board='board.png', mis='original.mis')
        key = client.post('/api/plans', json=names).json()['id']
        base = f'/api/plans/{key}'
        for role in names:
            data = template if role == 'mis' else image.getvalue()
            headers = {'X-Chunk-SHA256': hashlib.sha256(data).hexdigest()}
            assert client.put(f'{base}/inputs/{role}?offset=0', content=data, headers=headers).is_success
        info = client.post(f'{base}/prepare').json()
        assert client.get(base + '/thumbnail').headers['content-type'] == 'image/png'
        assert info['raster'] == '20,12'
        plan = dict(pairs=PAIRS, targets=[[20, 20], [40, 40]], raster=[20, 12])

        def project(kind, **changes):
            return client.post(f'{base}/project/{kind}', json={**plan, **changes})

        assert project('mis').status_code == 400
        plan['confirmed'] = True
        assert client.put(base, json=plan).is_success
        loaded = client.get(base).json()['plan']
        assert [t['position'] for t in loaded['targets']] == plan['targets']
        assert loaded['nextId'] == 3
        assert client.get('/api/plans').json()[0]['count'] == 2
        assert project('preview', diameter=60).json()['overlaps'] == [0, 1]
        loaded['targets'][0]['enabled'] = False
        loaded['targets'][1].update(id=17, name='cell', group='A')
        assert project('preview', targets=loaded['targets'], diameter=60).json()['overlaps'] == []
        subset = ET.fromstring(project('mis', targets=loaded['targets']).content)
        assert [a.get('Name') for a in subset.findall('Area')] == ['SB0017']
        assert 'SB0017' in project('csv', targets=loaded['targets']).text
        loaded['targets'][1]['enabled'] = False
        assert project('mis', targets=loaded['targets']).status_code == 400
        preview = project('preview').json()
        assert preview['regionsValid']
        assert preview['polygons'][0] == [[25, 43], [35, 43], [35, 37], [25, 37]]
        rows = list(csv.DictReader(io.StringIO(project('csv').content.decode('utf-8-sig'))))
        assert round(float(rows[0]['stage_x_um'])) == -40
        assert round(float(rows[0]['stage_y_um'])) == 120
        root = ET.fromstring(project('mis').content)
        areas = root.findall('Area')
        assert [a.get('Name') for a in areas] == [row['target'] for row in rows] == ['SB0001', 'SB0002']
        assert root.findtext('ImageFile') == 'board.png'
        assert len(root.findall('TeachPoint')) == 3
        for area, polygon in zip(areas, preview['polygons'], strict=True):
            assert area.get('Type') == '3'
            assert area.findtext('Method') == 'target.m'
            assert area.findtext('Raster') == '20,12'
            assert [p.text for p in area.findall('Point')] == [f'{int(x)},{int(y)}' for x, y in polygon]
        assert len(ET.fromstring(project('mis', append=True).content).findall('Area')) == 3
        assert project('mis', targets=[[20, 20], [20, 20]]).status_code == 400
        assert project('mis', targets=[[89, 20]]).status_code == 400
        assert project('mis', raster=None).status_code == 400
        assert project('mis', side=0.01).status_code == 400
        assert (tmp_path / 'plans' / key / 'mis.mis').read_bytes() == template


def test_empty_template_custom_side(tmp_path):
    path = tmp_path / 'empty.bak'
    path.write_bytes(TEMPLATE)
    template = Template(path)
    result = template.project(PAIRS, [[20, 20]], [100, 100], [100, 100], 8, None, (20, 12))
    area = ET.fromstring(template.draft(result, (20, 12), False, 'T')).find('Area')
    assert area.findtext('Method') == 'default.m'
    assert area.findtext('Point') == '28,42'


def test_marker_hints_reject_repeated_and_distant_clicks():
    corners = np.array([[-2, -2], [2, -2], [2, 2], [-2, 2]])
    markers = [dict(centre=c, corners=corners + c) for c in np.array([[5, 5], [80, 5], [80, 60]])]
    chosen = select_hinted_markers(markers, np.array([[79, 4], [81, 60]]))
    assert chosen[0] is markers[1] and chosen[1] is markers[2]
    for hints in ([[5, 5], [6, 6]], [[5, 5], [45, 50]]):
        with pytest.raises(ValueError, match='markers'):
            select_hinted_markers(markers, np.asarray(hints))
