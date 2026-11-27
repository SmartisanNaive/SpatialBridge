import csv
import io

import numpy as np
import pytest
from fastapi.testclient import TestClient

from spatialbridge.app import create_app
from spatialbridge.spectra import SBDReader
from spatialbridge.storage import Store
from test_spectra import sbd  # noqa: F401 -- shared synthetic SBD fixture


@pytest.fixture
def intensity_project(tmp_path, sbd):
    root = tmp_path / 'data'
    store = Store(root)
    coordinates = np.array([[100, 100], [140, 100], [100, 140], [140, 140]], dtype=float)
    arrays = {
        'spot_id': np.arange(4), 'raster': np.array([0, 0, 1, 1]),
        'original_x': np.array([0, 1, 0, 1]), 'original_y': np.array([0, 0, 1, 1]),
        'world_x': coordinates[:, 0], 'world_y': coordinates[:, 1],
        'mapped': np.ones(4, dtype=np.uint8), 'detected': np.array([1, 1, 1, 0], dtype=np.uint8),
        'pit_score': np.ones(4), 'pit_offset_px': np.zeros(4),
        'value_0': np.array([12.127, 20., 30., 40.]), 'value_1': np.array([1.037, 2., 3., 4.]),
    }
    for layer in ['pre', 'after']:
        for axis, column in [('x', 0), ('y', 1)]:
            arrays[f'{layer}_{axis}'] = coordinates[:, column]
    report = {
        'maldi_data': {'path': str(sbd), 'spot_count': 4},
        'spatial_mapping': {
            'available': True, 'automatic_values_enabled': True, 'spot_cache': 'sbd-spots.npz',
            'matrices': {'after_to_pre': np.eye(3).tolist()},
            'value_fields': [{'key': 'rms', 'label': 'Root Mean Square', 'index': 0},
                             {'key': 'tic', 'label': 'Total Ion Count', 'index': 1}],
        },
    }
    for project_id in ['p', 'other']:
        folder = root / 'projects' / project_id
        folder.mkdir(parents=True)
        np.savez_compressed(folder / 'sbd-spots.npz', **arrays)
        store.create_project(project_id, str(tmp_path))
        store.update_project(project_id, 'ready', {'report': report})
    store.close()
    return root


def test_field_edit_updates_queries_colors_and_csv_and_restores(intensity_project):
    cache = intensity_project / 'projects/p/sbd-spots.npz'
    original_cache = cache.read_bytes()
    with TestClient(create_app(intensity_project)) as client:
        url = '/api/projects/p/spots/0/intensity'
        response = client.put(url, json={'field': 'rms', 'value': 125.5})
        assert response.status_code == 200, response.text
        assert response.json() == {'spot_id': 0, 'value': 125.5, 'original_value': 12.127, 'manual_value': True}
        nearest = client.get('/api/projects/p/spots/nearest?x=100&y=100&layer=pre').json()
        assert nearest['spot_id'] == 0 and nearest['value'] == 125.5
        assert [item['value'] for item in nearest['normalizations']] == [125.5, 1.037]
        assert client.get('/api/projects/p/spots?field=rms').json()['items'][0]['value'] == 125.5
        colors = client.get('/api/projects/p/spots/intensities?field=rms').json()
        assert colors['has_overrides'] and colors['intensities'] == [125.5, 20, 30, 40]
        assert client.get('/api/projects/p/spots/intensities?field=tic').json()['intensities'][0] == 1.037
        assert client.get('/api/projects/other/spots/intensities?field=rms').json()['intensities'][0] == 12.127
        exported = client.get('/api/projects/p/burn-pits.csv?field=rms')
        assert float(list(csv.DictReader(io.StringIO(exported.text.lstrip('﻿'))))[0]['value']) == 125.5
    with TestClient(create_app(intensity_project)) as client:
        assert client.get('/api/projects/p/spots/intensities?field=rms').json()['intensities'][0] == 125.5
        assert client.put(url, json={'field': 'rms', 'value': 0}).json()['value'] == 0
        assert client.get('/api/projects/p/spots/intensities?field=rms').json()['intensities'][0] == 0
        reset = client.put(url, json={'field': 'rms', 'value': None})
        assert reset.json()['value'] == 12.127 and not reset.json()['manual_value']
        colors = client.get('/api/projects/p/spots/intensities?field=rms').json()
        assert not colors['has_overrides'] and colors['intensities'][0] == 12.127
    assert cache.read_bytes() == original_cache


def test_ion_edit_survives_reorder_and_isolates_extraction_context(intensity_project):
    target = {'mz': 100, 'tolerance': 1, 'unit': 'Da'}
    second = {'mz': 103, 'tolerance': 0, 'unit': 'Da'}
    url = '/api/projects/p/spots/2/intensity'
    with TestClient(create_app(intensity_project)) as client:
        response = client.put(url, json={'ion': target, 'value': 77})
        assert response.status_code == 200, response.text
        assert response.json()['original_value'] == 35
        def extract(**context):
            result = client.post('/api/projects/p/spectra/ions', json={'targets': [second, target], **context})
            assert result.status_code == 200, result.text
            return result.json()
        effective = extract()
        assert effective['channels'][1]['intensities'] == [10, 20, 77, 0]
        assert effective['channels'][1]['manual_originals'] == {'2': 35}
        assert effective['channels'][0]['intensities'] == [0, 0, 0, 40]
        assert extract(aggregation='max')['channels'][1]['intensities'][2] == 30
        assert extract(normalization='tic')['channels'][1]['intensities'][2] == 0
        assert extract(region='sub')['channels'][1]['intensities'] == [35, 0]
        assert client.put('/api/projects/p/spots/0/intensity', json={
            'ion': target, 'region': 'sub', 'value': 12,
        }).status_code == 404
        assert client.put('/api/projects/p/spots/3/intensity', json={
            'ion': target, 'region': 'sub', 'value': 123,
        }).status_code == 200
        subset = extract(region='sub')
        assert subset['spot_ids'] == [2, 3]
        assert subset['channels'][1]['intensities'] == [35, 123]
        assert client.post('/api/projects/other/spectra/ions', json={'targets': [target]}).json()['channels'][0]['intensities'][2] == 35
    with TestClient(create_app(intensity_project)) as client:
        assert client.post('/api/projects/p/spectra/ions', json={'targets': [target]}).json()['channels'][0]['intensities'][2] == 77
        assert client.put(url, json={'ion': target, 'value': 0}).json()['value'] == 0
        assert client.post('/api/projects/p/spectra/ions', json={'targets': [target]}).json()['channels'][0]['intensities'][2] == 0
        assert client.put(url, json={'ion': target, 'value': None}).json()['value'] == 35
        assert client.post('/api/projects/p/spectra/ions', json={'targets': [target]}).json()['channels'][0]['intensities'][2] == 35
        project = client.get('/api/projects/p').json()
        with SBDReader(project['report']['maldi_data']['path']) as reader:
            assert reader.ion_signals([target])['channels'][0]['intensities'][2] == 35


def test_manually_valued_grid_point_is_included_in_field_export(intensity_project):
    with TestClient(create_app(intensity_project)) as client:
        def rows():
            response = client.get('/api/projects/p/burn-pits.csv?field=rms')
            return list(csv.DictReader(io.StringIO(response.text.lstrip('﻿'))))
        assert {row['spot_id'] for row in rows()} == {'0', '1', '2'}
        assert client.put('/api/projects/p/spots/3/intensity', json={'field': 'rms', 'value': 123}).status_code == 200
        exported = {row['spot_id']: row for row in rows()}
        assert float(exported['3']['value']) == 123
        assert exported['3']['detected'] == 'False'
        assert client.put('/api/projects/p/spots/3/intensity', json={'field': 'rms', 'value': None}).status_code == 200
        assert {row['spot_id'] for row in rows()} == {'0', '1', '2'}


def test_intensity_edit_validation(intensity_project):
    with TestClient(create_app(intensity_project)) as client:
        url = '/api/projects/p/spots/0/intensity'
        for value in [-1, '', 'NaN', True]:
            assert client.put(url, json={'field': 'rms', 'value': value}).status_code == 422
        assert client.put(url, json={'field': 'rms'}).status_code == 422
        assert client.put(url, json={'value': 1}).status_code == 422
        assert client.put(url, json={'field': 'rms', 'ion': {'mz': 100}, 'value': 1}).status_code == 422
        assert client.put(url, json={'field': 'missing', 'value': 1}).status_code == 404
        assert client.put('/api/projects/p/spots/999/intensity', json={'field': 'rms', 'value': 1}).status_code == 404
        assert client.put('/api/projects/missing/spots/0/intensity', json={'field': 'rms', 'value': 1}).status_code == 404
        assert client.get('/api/projects/p/spots/intensities?field=missing').status_code == 404
