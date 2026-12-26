import csv
import hashlib
import io
import json
import subprocess
import sys
import uuid
import xml.etree.ElementTree as ET

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from spatialbridge.app import create_app
from spatialbridge.planning import Template, automatic_pairs, select_hinted_markers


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
    Image.new('RGB', (100, 100)).save(image, 'PNG', dpi=(254, 508))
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
        for role in ('board', 'pre'):
            assert info['spatial_calibration'][role]['pixel_size_x_um'] == 100
        with Image.open(next(tmp_path.rglob('microscopy.png'))) as gray:
            assert gray.mode == 'L'
            assert gray.info['dpi'] == (254, 508)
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
        assert loaded['strategy'] == 'single'
        assert project('samples').status_code == 400
        grid = dict(strategy='overlap', gridDiameter=20, targets=loaded['targets'])
        assert client.put(base, json={**plan, **grid}).is_success
        assert client.get(base).json()['plan']['strategy'] == 'overlap'
        assert client.get('/api/plans').json()[0]['gridStep'] == 10
        for kind in ('mis', 'py'):
            assert project(kind, **{**grid, 'gridDiameter': 15}).status_code == 400
            assert project(kind, **grid, gridArea=[0.1, 0.1]).status_code == 400
            assert project(kind, **grid, gridArea=[300, 300]).status_code == 400
        assert project('samples', **{**grid, 'gridDiameter': 15}).is_success
        assert project('preview', **grid, gridArea=[0, 12]).status_code == 422
        assert project('preview', strategy='unknown').status_code == 422
        assert project('preview', strategy='standard', gridDiameter=0).status_code == 422
        for strategy, step in [('standard', 20), ('overlap', 10)]:
            grid['strategy'] = strategy
            preview = project('preview', **grid).json()
            assert preview['overlaps'] == [] and preview['regionsValid']
            if strategy == 'overlap':
                assert preview['polygons'][1] == [[42, 68], [58, 68], [58, 52], [42, 52]]
                assert preview['regionStats']['estimatedSpots'][1] == pytest.approx(10.24)
                assert preview['lowSpotGrids'] == []
            area = ET.fromstring(project('mis', **grid, side=99, raster=None).content).find('Area')
            assert area.get('Name') == 'SB0017' and area.get('Type') == '3'
            assert area.findtext('Method') == 'target.m' and area.findtext('Raster') == f'{step},{step}'
            assert [p.text for p in area.findall('Point')] == [f'{int(x)},{int(y)}' for x, y in preview['polygons'][1]]
            assert np.allclose(preview['idealOffsets']['board'][0], [-step * .75, step * .75])
            assert len(ET.fromstring(project('mis', **grid, append=True).content).findall('Area')) == 2
            assert preview['sampleOffsets']['stage'][0] == [-step, -step]
            assert np.allclose(preview['sampleOffsets']['pre'][0], [-step / 2, step / 2])
            assert np.allclose(preview['coverageOffsets']['board'][0], [-(step + 10) / 2, (step + 10) / 2])
            targets = list(csv.DictReader(io.StringIO(project('csv', **grid).content.decode('utf-8-sig'))))
            assert len(targets) == 1 and targets[0]['point_count'] == '9'
            spots = list(csv.DictReader(io.StringIO(project('samples', **grid).content.decode('utf-8-sig'))))
            assert [row['point_id'] for row in spots] == [f'P{i:02d}' for i in range(1, 10)]
            assert all(row['target'] == 'SB0017' and row['group'] == 'A' for row in spots)
            assert [row['point_id'] for row in spots if row['is_center'] == 'True'] == ['P05']
            assert all(spots[4][key] == value for key, value in targets[0].items())
            assert float(spots[0]['stage_x_um']) == pytest.approx(-step)
            assert float(spots[0]['board_y_px']) == pytest.approx(60 + step / 2)
        assert project('preview', **grid, gridArea=[20, 32]).json()['clippedGrids'] == [1]
        rounded = project('preview', strategy='overlap', targets=[[40.2, 40.2]], gridArea=[25, 33]).json()
        assert rounded['clippedGrids'] == []
        assert rounded['regionStats']['centerShift'][0] == pytest.approx(0.4 * 2 ** 0.5)
        assert rounded['regionStats']['areaError'][0] == pytest.approx((24 * 32 / (25 * 33) - 1) * 100)
        grid['gridArea'] = [24, 32]
        custom = project('preview', **grid).json()
        stats = custom['regionStats']
        assert custom['lowSpotGrids'] == [1]
        assert np.allclose(stats['dimensions'][1], [24, 32])
        assert stats['estimatedSpots'][1] == pytest.approx(7.68)
        assert stats['areaError'][1] == pytest.approx(0, abs=1e-9)
        assert stats['centerShift'][1] == pytest.approx(0, abs=1e-9)
        script = tmp_path / 'generate_grid.py'
        script.write_bytes(project('py', **grid).content)
        output = tmp_path / 'grid.mis'
        subprocess.run([sys.executable, '-I', script, tmp_path / 'plans' / key / 'mis.mis', output],
                       check=True, timeout=30)
        assert output.read_bytes() == project('mis', **grid).content
        assert project('preview', strategy='standard').json()['overlaps'] == [0, 1]
        assert project('preview', strategy='overlap').json()['overlaps'] == []
        edge = dict(strategy='standard', targets=[[12, 20], [76, 30]])
        assert project('preview', **edge).json()['valid'] == [False, False]
        for kind in ('csv', 'samples'):
            assert project(kind, **edge).status_code == 400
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


def test_ideal_offsets_preserve_physical_size_before_export_rounding(tmp_path):
    path = tmp_path / 'plate.mis'
    path.write_bytes(TEMPLATE)
    template = Template(path)
    # The plate uses 2 µm/px. A 5 µm side spans 2.5 px before rounding.
    pairs = [[[0, 0], [10, 20]], [[50, 0], [35, 20]], [[0, 50], [10, 45]]]
    targets = [[20, 20], [41, 41]]
    result = template.project(pairs, targets, [100, 100], [100, 100], None, None, (5, 5))
    board = np.asarray(result['idealOffsets']['board'])
    pre = np.asarray(result['idealOffsets']['pre'])
    np.testing.assert_allclose(board.mean(axis=0), [0, 0], atol=1e-10)
    np.testing.assert_allclose(np.ptp(board, axis=0), [2.5, 2.5])
    np.testing.assert_allclose(pre, 2 * board)
    np.testing.assert_equal(np.ptp(result['polygons'], axis=1), [[2, 2], [3, 3]])
    np.testing.assert_allclose(np.ptp(result['prePolygons'], axis=1), [[4, 4], [6, 6]])
    root = ET.fromstring(template.draft(result, (5, 5), False, 'T'))
    for area, polygon in zip(root.findall('Area'), result['polygons'], strict=True):
        assert [p.text for p in area.findall('Point')] == [f'{int(x)},{int(y)}' for x, y in polygon]


def test_empty_template_custom_side(tmp_path):
    path = tmp_path / 'empty.bak'
    path.write_bytes(TEMPLATE)
    template = Template(path)
    result = template.project(PAIRS, [[20, 20]], [100, 100], [100, 100], 8, None, (20, 12))
    np.testing.assert_allclose(np.ptp(result['idealOffsets']['board'], axis=0), [4, 4])
    area = ET.fromstring(template.draft(result, (20, 12), False, 'T')).find('Area')
    assert area.findtext('Method') == 'default.m'
    assert area.findtext('Point') == '28,42'


def _ring_scene(tmp_path, variant):
    # Two parallel tracks have identical geometry; only the grain distinguishes them.
    rng = np.random.default_rng(42)
    plate = np.full((800, 560), 30, dtype=np.uint8)
    for x in (140, 420):
        for y in (140, 660):
            cv2.circle(plate, (x, y), 90, 175, -1)
            if variant != 'plain':
                plate[y-90:y+90, x-90:x+90] += rng.integers(0, 65, (180, 180), dtype=np.uint8)
            cv2.rectangle(plate, (x-32, y-32), (x+32, y+32), 30, -1)
    if variant == 'duplicate':
        plate[:, :280] = plate[:, 280:]
    crop = plate[:, 280:].copy()
    if variant == 'one_end':
        crop[:280] = plate[:280, :280]
    micro = cv2.resize(255 - crop[::-1, ::-1].T, None, fx=2, fy=2)
    board, pre = tmp_path / 'board.png', tmp_path / 'pre.png'
    Image.fromarray(plate).save(board)
    Image.fromarray(micro).save(pre)
    return pre, board


def test_auto_pairs_identify_reflected_inverted_plate_crop(tmp_path):
    pre, board = _ring_scene(tmp_path, 'unique')
    pairs = np.array(automatic_pairs(pre, board, None))
    assert pairs.shape == (8, 2, 2)
    expected = [559, 799] - (pairs[:, 0, ::-1] - .5) / 2
    np.testing.assert_allclose(pairs[:, 1], expected, atol=4)


@pytest.mark.parametrize('variant', ['duplicate', 'plain', 'one_end'])
def test_auto_pairs_require_unique_texture_at_both_ends(tmp_path, variant):
    pre, board = _ring_scene(tmp_path, variant)
    with pytest.raises(ValueError, match='ambiguous'):
        automatic_pairs(pre, board, None)


def test_marker_hints_reject_repeated_and_distant_clicks():
    corners = np.array([[-2, -2], [2, -2], [2, 2], [-2, 2]])
    markers = [dict(centre=c, corners=corners + c) for c in np.array([[5, 5], [80, 5], [80, 60]])]
    chosen = select_hinted_markers(markers, np.array([[79, 4], [81, 60]]))
    assert chosen[0] is markers[1] and chosen[1] is markers[2]
    for hints in ([[5, 5], [6, 6]], [[5, 5], [45, 50]]):
        with pytest.raises(ValueError, match='markers'):
            select_hinted_markers(markers, np.asarray(hints))


def test_new_plan_allows_optional_calibration_template(tmp_path):
    image = io.BytesIO()
    Image.new('L', (100, 100)).save(image, 'PNG')
    with TestClient(create_app(tmp_path)) as client:
        names = dict(pre='pre.png', board='board.png')
        assert client.post('/api/plans', json={**names, 'mis': ''}).status_code == 400
        # Creating with a declared template filename still requires uploading it.
        declared = client.post('/api/plans', json={**names, 'mis': 'plate.bak'}).json()['id']
        assert client.post(f'/api/plans/{declared}/prepare').json()['detail'] == 'template'
        assert client.get('/api/plans').json() == []

        # Creating without a template (omitted or explicit null) prepares for pixel-only planning.
        key = client.post('/api/plans', json=names).json()['id']
        base = f'/api/plans/{key}'
        mis_headers = {'X-Chunk-SHA256': hashlib.sha256(TEMPLATE).hexdigest()}
        assert client.put(f'{base}/inputs/mis?offset=0', content=TEMPLATE, headers=mis_headers).status_code == 400
        for role in ('pre', 'board'):
            data = image.getvalue()
            headers = {'X-Chunk-SHA256': hashlib.sha256(data).hexdigest()}
            assert client.put(f'{base}/inputs/{role}?offset=0', content=data, headers=headers).is_success
        info = client.post(f'{base}/prepare').json()
        assert info['names']['mis'] is None
        assert info['image'] == ''
        assert info['teach'] == []
        assert info['areaCount'] == 0
        assert info['outlines'] == []
        assert info['raster'] is None
        assert info['method'] is None
        assert info['pre'] == [100, 100]
        assert info['board'] == [100, 100]
        assert client.get('/api/plans').json()[0]['template'] is None

        plan = dict(pairs=PAIRS, targets=[[20, 20]], raster=[20, 12], confirmed=True)
        preview = client.post(f'{base}/project/preview', json=plan).json()
        assert preview['board'][0] == pytest.approx([30, 40])
        assert preview['stage'] == [] and not preview['regionsValid']
        for kind in ('mis', 'csv', 'py'):
            assert client.post(f'{base}/project/{kind}', json=plan).json()['detail'] == 'unattached'

        # Attaching a calibration template later unlocks exports.
        assert client.put(f'{base}/template?name=late.mis', content=TEMPLATE, headers=mis_headers).is_success
        assert client.post(f'{base}/project/mis', json=plan).is_success

        # Explicit null is also accepted.
        key_null = client.post('/api/plans', json={**names, 'mis': None}).json()['id']
        for role in ('pre', 'board'):
            data = image.getvalue()
            headers = {'X-Chunk-SHA256': hashlib.sha256(data).hexdigest()}
            assert client.put(f'/api/plans/{key_null}/inputs/{role}?offset=0', content=data, headers=headers).is_success
        assert client.post(f'/api/plans/{key_null}/prepare').json()['names']['mis'] is None


def test_board_name_is_advisory_but_teach_points_must_fit(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        for width, expected in [(51, 200), (50, 400)]:
            names = dict(pre='pre.png', board='board_multires.png', mis='plate.mis')
            key = client.post('/api/plans', json=names).json()['id']
            base = f'/api/plans/{key}'
            image = io.BytesIO()
            Image.new('L', (width, 100)).save(image, 'PNG')
            for role in names:
                blob = TEMPLATE if role == 'mis' else image.getvalue()
                headers = {'X-Chunk-SHA256': hashlib.sha256(blob).hexdigest()}
                assert client.put(f'{base}/inputs/{role}?offset=0', content=blob, headers=headers).is_success
            response = client.post(f'{base}/prepare')
            assert response.status_code == expected
            if expected == 200:
                assert response.json()['image'] == 'board.png'
                assert response.json()['names']['board'] == 'board_multires.png'
            else:
                assert response.json()['detail'] == 'bounds'


def test_legacy_plan_attach_and_reproduce_script(tmp_path):
    key = '1' * 32
    folder = tmp_path / 'data' / 'plans' / key
    folder.mkdir(parents=True)
    info = dict(names=dict(pre='pre.png', board='board.png', mis=None), pre=[100, 100],
                board=[100, 100], image='', teach=[], areaCount=0, outlines=[], raster=None, method=None)
    (folder / 'ready.json').write_text(json.dumps(info), encoding='utf-8')
    with TestClient(create_app(tmp_path / 'data')) as client:
        base = f'/api/plans/{key}'
        assert client.get('/api/plans').json()[0]['template'] is None
        assert client.get(base).json()['info'] == info
        plan = dict(pairs=[], targets=[dict(id=7, position=[20, 20]), dict(id=8, position=[0, 0], enabled=False)])
        assert client.put(base, json=plan).is_success
        restored = client.get(base).json()['plan']['targets']
        assert [row['id'] for row in restored] == [7, 8]
        assert [row['enabled'] for row in restored] == [True, False]
        plan.update(pairs=PAIRS, confirmed=True, raster=[20, 12])
        preview = client.post(base + '/project/preview', json=plan).json()
        assert preview['board'][0] == pytest.approx([30, 40])
        assert preview['idealOffsets'] is None
        assert preview['stage'] == [] and not preview['regionsValid']
        for kind in ('py', 'mis', 'csv'):
            assert client.post(base + '/project/' + kind, json=plan).json()['detail'] == 'unattached'

        def attach(blob):
            return client.put(base + '/template?name=calibration.bak', content=blob,
                              headers={'X-Chunk-SHA256': hashlib.sha256(blob).hexdigest()})

        assert attach(b'<invalid/>').status_code == 400
        assert attach(TEMPLATE.replace(b'50,0;', b'200,0;')).json()['detail'] == 'bounds'
        assert client.get(base).json()['info']['names']['mis'] is None
        assert attach(TEMPLATE).is_success
        assert attach(TEMPLATE).status_code == 409
        assert client.get(base).json()['info']['names']['mis'] == 'calibration.bak'
        assert client.get('/api/plans').json()[0]['template'] == 'calibration.bak'
        assert client.post(base + '/project/py', json={**plan, 'confirmed': False}).status_code == 400
        script = client.post(base + '/project/py', json=plan)
        assert script.is_success
        expected = client.post(base + '/project/mis', json=plan).content
        csv_data = client.post(base + '/project/csv', json=plan).content

    path = tmp_path / 'generate.py'
    path.write_bytes(script.content)
    template = tmp_path / 'original.bak'
    template.write_bytes(TEMPLATE)
    output = tmp_path / 'out.mis'
    targets = tmp_path / 'targets.csv'

    def run(*extra):
        return subprocess.run([sys.executable, '-I', path, template, output, *extra],
                              cwd=tmp_path, capture_output=True, timeout=30)

    assert run().returncode == 0
    assert output.read_bytes() == expected
    assert run().returncode != 0  # no overwrite
    output.unlink()
    targets.write_bytes(csv_data)
    assert run('--csv', targets).returncode == 0
    assert output.read_bytes() == expected
    output.unlink()
    targets.write_text('x,y\n25,25\n35,35\n', encoding='utf-8')
    assert run('--csv', targets).returncode == 0
    assert len(ET.parse(output).findall('Area')) == 2
    output.unlink()
    targets.write_text('x,y\n200,25\n', encoding='utf-8')
    assert run('--csv', targets).returncode != 0
    template.write_bytes(TEMPLATE.replace(b'default.m', b'other.m'))
    assert run().returncode != 0
    assert not output.exists()


def test_delete_plan(tmp_path):
    key = uuid.uuid4().hex
    folder = tmp_path / 'data' / 'plans' / key
    folder.mkdir(parents=True)
    info = dict(names=dict(pre='pre.png', board='board.png', mis=None), pre=[100, 100],
                board=[100, 100], image='', teach=[], areaCount=0, outlines=[], raster=None, method=None)
    (folder / 'ready.json').write_text(json.dumps(info), encoding='utf-8')
    with TestClient(create_app(tmp_path / 'data')) as client:
        assert len(client.get('/api/plans').json()) == 1
        assert client.delete(f'/api/plans/{key}').is_success
        assert not folder.exists()
        assert client.get('/api/plans').json() == []
        assert client.delete(f'/api/plans/{key}').status_code == 404


def test_plan_preview_stitches_pyramid(tmp_path):
    from spatialbridge.tiles import build_tile_pyramid

    key = uuid.uuid4().hex
    folder = tmp_path / 'data' / 'plans' / key
    folder.mkdir(parents=True)
    src = folder / 'src.png'
    Image.new('L', (640, 320), color=180).save(src)
    board_manifest = build_tile_pyramid(src, folder / 'board')
    pre_manifest = build_tile_pyramid(src, folder / 'pre')
    info = dict(
        names=dict(pre='pre.png', board='board.png', mis=None),
        pre=[pre_manifest['width'], pre_manifest['height']],
        board=[board_manifest['width'], board_manifest['height']],
        tileSize=board_manifest['tile_size'],
        image='', teach=[], areaCount=0, outlines=[], raster=None, method=None,
    )
    (folder / 'ready.json').write_text(json.dumps(info), encoding='utf-8')
    with TestClient(create_app(tmp_path / 'data')) as client:
        res = client.get(f'/api/plans/{key}/preview/pre?max_width=320')
        assert res.status_code == 200
        assert res.headers['content-type'] == 'image/png'
        with Image.open(io.BytesIO(res.content)) as img:
            assert img.size == (320, 160)
        assert client.get(f'/api/plans/{key}/preview/board?max_width=1024').status_code == 200
