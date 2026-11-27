import numpy as np
from fastapi.testclient import TestClient

from spatialbridge.app import create_app
from spatialbridge.cropped import fit_cropped_regions
from spatialbridge.registration import transform_points
from spatialbridge.storage import Store


def strips():
    originals, rasters, groups = [], [], []
    base = np.array([[0., 1., 100.], [-1., 0., 600.], [0., 0., 1.]])
    for key, (start, length) in enumerate([(0, 30), (50, 25), (100, 15)]):
        original = np.array([[x, y] for x in range(45 + key * 3) for y in range(start, start + length)])
        visible = original[(original[:, 0] >= 16) & (original[:, 0] <= 29)]
        points = transform_points(base, visible * 20.)
        indices = visible - np.array([16 + key, start + length - 1])
        groups.append((points, indices, {"cycle_conflicts": 0}))
        originals.append(original)
        rasters.append(np.full(len(original), key))
    original = np.concatenate(originals)
    world = original * 20.
    marker_world = np.array([[25., -10.], [25., 140.]]) * 20
    return groups, original, np.concatenate(rasters), world, base, marker_world


def test_joint_strips_align_all_regions_but_keep_cropped_row_identity_provisional():
    groups, original, raster, world, base, marker_world = strips()
    result = fit_cropped_regions(groups, original, raster, world, base, marker_world,
                                 transform_points(base, marker_world), 20, np.array([20., 20.]), (3000, 300))

    assert result is not None
    assert result["mapped_rasters"] == [0, 1, 2]
    assert [r["observed_columns"] for r in result["regions"]] == [30, 25, 15]
    assert result["optical_validation"]["passed"]
    assert result["optical_validation"]["final_fit"]["p95_px"] < 1e-6
    identity = result["identity_validation"]
    assert identity["region_assignment_resolved"]
    assert not identity["resolved"]
    assert not identity["automatic_values_enabled"]
    for key in range(3):
        predicted = result["coordinate_model_points"][raster == key]
        assert np.isfinite(predicted).all(axis=1).any()
    assert np.isnan(result["coordinate_model_points"][original[:, 0] < 16]).all()


def test_joint_strips_reject_incorrect_full_column_span():
    groups, original, raster, world, base, marker_world = strips()
    points, indices, topology = groups[1]
    keep = indices[:, 1] > indices[:, 1].min() + 4
    groups[1] = (points[keep], indices[keep], topology)
    assert fit_cropped_regions(groups, original, raster, world, base, marker_world,
                               transform_points(base, marker_world), 20, np.array([20., 20.]), (3000, 300)) is None


def test_joint_strips_reject_inconsistent_inter_region_geometry():
    groups, original, raster, world, base, marker_world = strips()
    points, indices, topology = groups[1]
    groups[1] = (points + [300., 0.], indices, topology)
    assert fit_cropped_regions(groups, original, raster, world, base, marker_world,
                               transform_points(base, marker_world), 20, np.array([20., 20.]), (3000, 300)) is None


def test_regional_overlay_is_available_for_all_rasters_without_coordinate_based_values(tmp_path):
    data_dir = tmp_path / "data"
    project_dir = data_dir / "projects" / "cropped"
    project_dir.mkdir(parents=True)
    count = 6
    np.savez(project_dir / "spots.npz", spot_id=np.arange(count), raster=np.repeat([0, 1, 2], 2),
             mapped=np.ones(count, dtype=np.uint8), detected=np.ones(count, dtype=np.uint8),
             pre_x=np.arange(count, dtype=float), pre_y=np.ones(count),
             after_x=np.arange(count, dtype=float), after_y=np.ones(count),
             original_x=np.arange(count, dtype=float), original_y=np.ones(count),
             world_x=np.arange(count, dtype=float), world_y=np.ones(count))
    store = Store(data_dir)
    store.create_project("cropped", "unused", "Cropped regions", "directory")
    store.update_project("cropped", "ready", {"report": {"spatial_mapping": {
        "available": True, "status": "warning", "automatic_values_enabled": False,
        "spot_cache": "spots.npz", "primary_raster": 0, "mapped_rasters": [0, 1, 2],
    }}})
    store.close()
    with TestClient(create_app(data_dir)) as client:
        overlay = client.get("/api/projects/cropped/spots/overlay?mapped=true")
        assert overlay.status_code == 200, overlay.text
        assert overlay.json()["total"] == 6
        for path in ("spots/nearest?x=1&y=1", "spots", "burn-pits.csv"):
            result = client.get(f"/api/projects/cropped/{path}")
            assert result.status_code == 409, result.text
            assert "绝对行号" in result.json()["detail"]
