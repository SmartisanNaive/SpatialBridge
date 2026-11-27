"""SBD optical-reference alignment must work without an ion heat map."""
import numpy as np
import pytest
from PIL import Image, ImageDraw

from spatialbridge import integration
from spatialbridge.integration import _board_to_microscopy, _partial_board_to_microscopy, build_spatial_mapping
from spatialbridge.registration import RegistrationError, transform_points


def make_board(path):
    image = Image.new("L", (1400, 800), 255)
    draw = ImageDraw.Draw(image)
    for x, y in [(100, 200), (700, 200), (100, 650), (1200, 650)]:
        draw.ellipse((x - 45, y - 45, x + 45, y + 45), fill=0)
        draw.rectangle((x - 15, y - 15, x + 15, y + 15), fill=255)
    image.save(path)
    return image


def test_board_alignment_selects_primary_region_instead_of_widest_marker_pair(tmp_path):
    board = tmp_path / "board.png"
    after = tmp_path / "after.png"
    make_board(board).crop((0, 0, 800, 400)).save(after)
    world = np.array([[x, y] for x in range(180, 640, 20) for y in range(170, 231, 20)], dtype=float)
    result = _board_to_microscopy(board, after, np.eye(3), world,
                                  np.zeros(len(world), dtype=int), np.array([[20., 20.]]))
    assert result.metric["primary_coverage"] == 1.0
    assert np.allclose(transform_points(np.asarray(result.matrix), world), world, atol=1)


def test_board_alignment_rejects_region_outside_microscopy(tmp_path):
    board = tmp_path / "board.png"
    after = tmp_path / "after.png"
    make_board(board).crop((0, 0, 800, 400)).save(after)
    world = np.array([[10000., 10000.], [10020., 10020.]])
    with pytest.raises(RegistrationError, match="可靠对应关系"):
        _board_to_microscopy(board, after, np.eye(3), world,
                            np.zeros(2, dtype=int), np.array([[20., 20.]]))


def test_three_file_import_checks_embedded_board_without_requiring_heatmap(tmp_path):
    h5py = pytest.importorskip("h5py")
    sbd = tmp_path / "sample.sbd"
    with h5py.File(sbd, "w") as handle:
        handle.create_group("OpticalImages")
    result, artifacts = build_spatial_mapping(tmp_path, tmp_path / "pre.png", tmp_path / "after.png",
                                              sbd, [], [], np.eye(3).tolist())
    assert not result["available"]
    assert "内嵌板图" in result["reason"]
    assert "热图" not in result["reason"]
    assert artifacts is None


def _mock_partial_observations(monkeypatch, points, indices):
    markers = [{"centre": np.array([x, 50.]),
                "corners": np.array([[x - 10, 40], [x + 10, 40], [x + 10, 60], [x - 10, 60]], dtype=float)}
               for x in (50, 550)]
    monkeypatch.setattr(integration, "load_gray", lambda path: (np.zeros((600, 600), dtype=np.uint8), 1.))
    monkeypatch.setattr(integration, "dimensions", lambda path: (2000, 2000))
    monkeypatch.setattr(integration, "detect_markers", lambda image, **kwargs: markers)
    monkeypatch.setattr(integration, "_prepare_burn_pit_response",
                        lambda path, pitch: {"image": np.zeros((600, 600), dtype=np.uint8), "scale": 1.})
    monkeypatch.setattr(integration, "recover_optical_lattice", lambda *args:
                        (points, indices, {"cycle_conflicts": 0, "connected_count": len(points)}))


def test_partial_matching_can_choose_a_smaller_visible_raster(tmp_path, monkeypatch):
    rng = np.random.default_rng(42)
    original = np.array([[x, y] for x in range(50) for y in range(70)])
    original = original[rng.random(len(original)) > .25]
    crop = original[(original[:, 0] >= 12) & (original[:, 0] <= 29) &
                    (original[:, 1] >= 15) & (original[:, 1] <= 39)]
    points = np.column_stack((crop[:, 1] * 20 + 100, 900 - crop[:, 0] * 20)).astype(float)
    _mock_partial_observations(monkeypatch, points, crop * [1, -1] + [7, 11])
    other = np.array([[x, y] for x in range(200) for y in range(200)])
    other = other[rng.random(len(other)) < .10] + [500, 500]
    full_original = np.concatenate([other, original])
    sbd = {"world_to_board": np.eye(3), "original": full_original,
           "world": full_original.astype(float) * 20,
           "raster": np.r_[np.zeros(len(other), dtype=int), np.ones(len(original), dtype=int)],
           "spot_sizes": np.full((len(full_original), 2), 20.)}
    registration, lattice, details = _partial_board_to_microscopy(tmp_path / "board.png", tmp_path / "after.png", sbd)

    assert len(other) > len(original)
    assert registration is not None
    assert details["identity_resolved"]
    assert lattice["primary_raster"] == 1
    assert lattice["optical_validation"]["passed"]
    assert np.isnan(lattice["coordinate_model_points"][:len(other)]).all()


def test_partial_repeated_grid_reports_ambiguity_without_assigning_spots(tmp_path, monkeypatch):
    original = np.array([[x, y] for x in range(50) for y in range(70)])
    indices = np.array([[x, y] for x in range(12) for y in range(20)])
    _mock_partial_observations(monkeypatch, indices.astype(float) * 20, indices)
    sbd = {"world_to_board": np.eye(3), "original": original, "world": original.astype(float) * 20,
           "raster": np.zeros(len(original), dtype=int), "spot_sizes": np.full((len(original), 2), 20.)}
    registration, lattice, details = _partial_board_to_microscopy(tmp_path / "board.png", tmp_path / "after.png", sbd)

    assert registration is None
    assert lattice is None
    assert details["observed_node_count"] == 240
    assert not details["identity_resolved"]
    assert "无法唯一确定" in details["reason"]
    assert not (tmp_path / "sbd-spots.npz").exists()
