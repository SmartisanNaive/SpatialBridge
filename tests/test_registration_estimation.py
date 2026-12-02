import csv
import io
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from spatialbridge.app import create_app
from spatialbridge.estimation import estimate_cropped_mapping
from spatialbridge.lattice import evaluate_coordinate_model
from spatialbridge.storage import Store


def cropped_fixture():
    original = np.array([[x, y] for x in range(25) for y in range(12)], dtype=float)
    world = original * 20
    model = {
        'degree': 1, 'normalization': {'center': [0., 0.], 'scale': [1., 1.]},
        'coefficients': [[100., 100.], [.5, 0.], [0., .5]],
        'valid_domain': {'world': [160., 40., 280., 180.]},
        'grid_geometry': {'spot_size_um': [20., 20.]},
    }
    coordinates = evaluate_coordinate_model(model, world, enforce_domain=True)
    mapped = np.isfinite(coordinates).all(axis=1)
    report = {'sources': [{'key': layer, 'width': 500, 'height': 500} for layer in ['pre', 'after']],
              'spatial_mapping': {
                  'available': True, 'status': 'warning', 'automatic_values_enabled': False,
                  'identity_validation': {'resolved': False, 'cropped_axis': 'original_x'},
                  'coordinate_model': model, 'calibration_version': 'cropped-test',
                  'matrices': {'after_to_pre': np.eye(3).tolist()}, 'spot_cache': 'sbd-spots.npz',
                  'value_fields': [{'key': 'raw', 'label': 'Raw', 'index': 0}],
              }}
    arrays = {'spot_id': np.arange(len(world)), 'raster': np.zeros(len(world), dtype=np.int16),
              'world_x': world[:, 0], 'world_y': world[:, 1], 'original_x': original[:, 0],
              'original_y': original[:, 1], 'mapped': mapped.astype(np.uint8),
              'detected': mapped.astype(np.uint8), 'pit_score': np.ones(len(world)),
              'pit_offset_px': np.zeros(len(world)), 'value_0': np.arange(len(world), dtype=float)}
    for layer in ['pre', 'after']:
        for index, axis in enumerate('xy'):
            arrays[f'{layer}_{axis}'] = coordinates[:, index].copy()
            arrays[f'grid_{layer}_{axis}'] = coordinates[:, index].copy()
    return report, arrays


def test_positive_row_assumption_preserves_measurements_and_changes_correspondence():
    report, arrays = cropped_fixture()
    changed, result = estimate_cropped_mapping(report, arrays)
    # Row 11 is assigned the former physical location of row 8, a +3 ID offset.
    old, new = 8 * 12 + 4, 11 * 12 + 4
    assert result['after_x'][new] == pytest.approx(arrays['after_x'][old])
    assert result['after_y'][new] == pytest.approx(arrays['after_y'][old])
    np.testing.assert_array_equal(result['value_0'], arrays['value_0'])
    np.testing.assert_array_equal(result['spot_id'], arrays['spot_id'])
    assert not report['spatial_mapping']['automatic_values_enabled']
    assert report['spatial_mapping']['coordinate_model']['normalization']['center'] == [0., 0.]
    assert changed['spatial_mapping']['automatic_values_enabled']
    assert changed['spatial_mapping']['status'] == 'warning'
    assert not changed['spatial_mapping']['identity_validation']['resolved']
    assert changed['spatial_mapping']['coordinate_model']['calibration_status'] == 'estimated'
    assert result['detected'][new]


def test_completion_is_bounded_and_never_becomes_optically_detected():
    report, arrays = cropped_fixture()
    changed, result = estimate_cropped_mapping(report, arrays)
    completed = result['geometry_estimated'].astype(bool)
    assert completed.any()
    assert not result['detected'][completed].any()
    assert result['identity_estimated'][completed].all()
    mapped_rows = arrays['original_x'][result['mapped'].astype(bool)]
    assert mapped_rows.min() == 7  # Original lower bound 8 + 3 - 4.
    assert mapped_rows.max() == 21  # Original upper bound 14 + 3 + 4.
    assert changed['spatial_mapping']['estimation']['completed_spot_count'] == int(completed.sum())
    _, no_completion = estimate_cropped_mapping(report, arrays, max_completion_steps=0)
    assert not no_completion['geometry_estimated'].any()
    with pytest.raises(ValueError):
        estimate_cropped_mapping(report, arrays, max_completion_steps=5)
    with pytest.raises(ValueError):
        estimate_cropped_mapping(changed, result)


def test_zero_offset_without_completion_keeps_current_grid_and_measurements():
    report, arrays = cropped_fixture()
    changed, result = estimate_cropped_mapping(report, arrays, row_offset_steps=0, max_completion_steps=0)
    np.testing.assert_array_equal(result['mapped'], arrays['mapped'])
    np.testing.assert_allclose(result['after_x'], arrays['after_x'], equal_nan=True)
    np.testing.assert_allclose(result['after_y'], arrays['after_y'], equal_nan=True)
    np.testing.assert_array_equal(result['value_0'], arrays['value_0'])
    np.testing.assert_array_equal(result['spot_id'], arrays['spot_id'])
    assert not result['geometry_estimated'].any()
    assert result['identity_estimated'][result['mapped'].astype(bool)].all()
    assert changed['spatial_mapping']['automatic_values_enabled']
    assert not changed['spatial_mapping']['identity_validation']['resolved']


def test_assumed_rows_api_preserves_original_cache_and_labels_exports(tmp_path):
    report, arrays = cropped_fixture()
    project_dir = tmp_path / 'projects' / 'cropped'
    project_dir.mkdir(parents=True)
    cache = project_dir / 'sbd-spots.npz'
    np.savez_compressed(cache, **arrays)
    original_bytes = cache.read_bytes()
    store = Store(tmp_path)
    store.create_project('cropped', 'unused', 'Cropped', 'directory')
    store.update_project('cropped', 'ready', {'report': report})
    store.close()
    with TestClient(create_app(tmp_path)) as client:
        response = client.post('/api/projects/cropped/registration/estimate', json={})
        assert response.status_code == 200, response.text
        mapping = response.json()['report']['spatial_mapping']
        assert mapping['estimation']['row_offset_steps'] == 3
        assert cache.read_bytes() == original_bytes
        assert json.loads((project_dir / 'report-before-row-estimate.json').read_text(encoding='utf-8')) == report
        assert mapping['spot_cache'] != cache.name
        assert client.post('/api/projects/cropped/registration/estimate', json={}).status_code == 200
        assert client.post('/api/projects/cropped/registration/estimate', json={'row_offset_steps': 5}).status_code == 422
        assert client.post('/api/projects/cropped/registration/estimate', json={'row_offset_steps': 3.5}).status_code == 422
        overlay = client.get('/api/projects/cropped/spots/overlay').json()
        assert any(item['geometry_estimated'] for item in overlay['items'])
        point = next(item for item in overlay['items'] if item['geometry_estimated'])
        nearest = client.get('/api/projects/cropped/spots/nearest', params={
            'x': point['x'], 'y': point['y'], 'detected_only': False,
        })
        assert nearest.status_code == 200, nearest.text
        assert nearest.json()['geometry_estimated']
        assert nearest.json()['row_offset_steps'] == 3
        assert nearest.json()['value'] == arrays['value_0'][point['spot_id']]
        exported = client.get('/api/projects/cropped/burn-pits.csv')
        assert exported.status_code == 200, exported.text
        rows = list(csv.DictReader(io.StringIO(exported.text.lstrip('﻿'))))
        assert len(rows) == overlay['total']
        assert any(row['geometry_estimated'] == 'True' and row['detected'] == 'False' for row in rows)
        assert all(row['identity_estimated'] == 'True' and row['row_offset_steps'] == '3' for row in rows)


def test_repeated_row_adjustments_use_original_mapping_and_can_return_to_prior_offset(tmp_path):
    report, arrays = cropped_fixture()
    project_dir = tmp_path / 'projects' / 'cropped'
    project_dir.mkdir(parents=True)
    cache = project_dir / 'sbd-spots.npz'
    np.savez_compressed(cache, **arrays)
    original_bytes = cache.read_bytes()
    store = Store(tmp_path)
    store.create_project('cropped', 'unused', 'Cropped', 'directory')
    store.update_project('cropped', 'ready', {'report': report})
    store.close()
    with TestClient(create_app(tmp_path)) as client:
        # Return to cached offsets and change edge completion too.
        for offset, completion in [(0, 0), (1, 0), (2, 0), (1, 0), (-4, 2), (4, 0), (0, 0)]:
            response = client.post('/api/projects/cropped/registration/estimate', json={
                'row_offset_steps': offset, 'max_completion_steps': completion,
            })
            assert response.status_code == 200, response.text
            mapping = response.json()['report']['spatial_mapping']
            assert mapping['estimation']['row_offset_steps'] == offset
            assert mapping['estimation']['max_completion_steps'] == completion
            _, expected = estimate_cropped_mapping(report, arrays, offset, completion)
            with np.load(project_dir / mapping['spot_cache']) as actual:
                for key in ['pre_x', 'pre_y', 'mapped', 'detected', 'spot_id', 'value_0']:
                    np.testing.assert_allclose(actual[key], expected[key], equal_nan=True)
            assert cache.read_bytes() == original_bytes
            assert json.loads((project_dir / 'report-before-row-estimate.json').read_text(encoding='utf-8')) == report
            assert client.get('/api/projects/cropped/spots/overlay?mapped=true').json()['total'] == int(expected['mapped'].sum())
        assert client.post('/api/projects/cropped/registration/estimate', json={'row_offset_steps': -5}).status_code == 422
    # Subsequent sessions can also adjust a previously estimated project.
    with TestClient(create_app(tmp_path)) as client:
        response = client.post('/api/projects/cropped/registration/estimate', json={
            'row_offset_steps': -1, 'max_completion_steps': 0,
        })
        assert response.status_code == 200, response.text
        assert response.json()['report']['spatial_mapping']['estimation']['row_offset_steps'] == -1
