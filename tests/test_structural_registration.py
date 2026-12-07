"""Shared image structure must resolve identity independently of square markers."""
import cv2
import numpy as np
import pytest

from spatialbridge.integration import _clear_lattice_geometry
from spatialbridge.registration import transform_points
from spatialbridge.structural_registration import structural_marker_registration


def scene(*, texture=True, repeated=False):
    image = np.full((800, 1000), 165, dtype=np.uint8)
    markers = []
    for x, y in [(100, 180), (900, 180), (100, 620), (900, 620)]:
        cv2.circle(image, (x, y), 42, 25, -1)
        cv2.rectangle(image, (x - 14, y - 14), (x + 14, y + 14), 245, -1)
        markers.append({"centre": np.array([x, y], dtype=float),
                        "corners": np.array([[x-14, y-14], [x+14, y-14],
                                             [x+14, y+14], [x-14, y+14]], dtype=float)})
    if texture:
        for x, points in [
            (230, [(0, 0), (28, 65), (8, 150), (44, 230), (15, 359)]),
            (450, [(20, 0), (0, 90), (32, 150), (2, 260), (45, 359)]),
            (700, [(40, 0), (0, 70), (30, 200), (5, 300), (24, 359)]),
        ]:
            contour = np.array([[x + dx, y] for dx, y in points], dtype=np.int32)
            cv2.polylines(image, [contour], False, 55, 9)
        cv2.ellipse(image, (570, 90), (28, 17), 30, 0, 360, 70, 5)
    if repeated:
        image[440:] = image[:360]
    return image, markers


def points():
    first = np.array([[x, y] for x in range(180, 821, 12) for y in range(500, 741, 12)], dtype=float)
    second = np.array([[x, y] for x in range(180, 821, 20) for y in range(100, 261, 20)], dtype=float)
    return np.vstack([first, second]), np.r_[np.zeros(len(first), dtype=int), np.ones(len(second), dtype=int)]


@pytest.mark.parametrize("reflected", [False, True])
def test_structure_selects_visible_smaller_raster_and_resolves_rotated_contrast(reflected):
    source, markers = scene()
    matrix = np.array([[0., -1., 359.], [1., 0., 0.], [0., 0., 1.]])
    if reflected:
        matrix = np.array([[-1., 0., 359.], [0., 1., 0.], [0., 0., 1.]]) @ matrix
    target = 255 - cv2.warpPerspective(source, matrix, (360, 1000))
    target_markers = [{"centre": transform_points(matrix, item["centre"][None])[0],
                       "corners": transform_points(matrix, item["corners"])} for item in markers[:2]]
    world, raster = points()
    result = structural_marker_registration(source, target, markers, target_markers, world, raster)
    assert result is not None
    fitted, metric = result
    assert metric["primary_raster"] == 1  # The largest raster is outside the microscope field.
    assert metric["primary_coverage"] == 1.0
    assert metric["hypothesis_margin"] >= .08
    assert sum(value >= .15 for value in metric["regional_correlations"]) >= 3
    assert np.allclose(transform_points(fitted, world[raster == 1]),
                       transform_points(matrix, world[raster == 1]), atol=2)


def test_repeated_marker_circles_without_shared_structure_do_not_establish_identity():
    source, markers = scene(texture=False)
    world, raster = points()
    result = structural_marker_registration(source, source[:360].copy(), markers, markers[:2], world, raster)
    assert result is None


def test_fixed_lower_right_anchor_cannot_reverse_a_resolved_optical_orientation():
    original = np.array([[x, y] for x in range(10) for y in range(10)], dtype=float)
    # Original x points down, unlike the legacy lower-right anchor's assumption.
    matrix = np.array([[0., 20., 100.], [20., 0., 100.], [0., 0., 1.]])
    predicted = transform_points(matrix, original)
    image = np.zeros((500, 500), dtype=np.uint8)
    for x, y in predicted.astype(int):
        cv2.rectangle(image, (x-5, y-5), (x+5, y+5), 255, -1)
    result = _clear_lattice_geometry(image, 1., 20., [100., 100., 280., 280.],
                                     original, np.zeros(len(original), dtype=int),
                                     predicted, original, matrix, 0)
    assert result is None


def test_duplicate_regions_reject_ambiguous_structural_match():
    source, markers = scene(repeated=True)
    world, raster = points()
    result = structural_marker_registration(source, source[:360].copy(), markers, markers[:2], world, raster)
    assert result is None


def test_vertical_strip_and_many_board_markers_are_resolved():
    source, markers = scene()
    decoy_markers = [
        {"centre": np.array([20.0 + i * 10, 20.0]), "corners": np.array([[15.0 + i * 10, 15.0], [25.0 + i * 10, 15.0], [25.0 + i * 10, 25.0], [15.0 + i * 10, 25.0]])}
        for i in range(12)
    ]
    all_markers = decoy_markers + markers
    matrix = np.array([[0., -1., 359.], [1., 0., 0.], [0., 0., 1.]])
    # Transpose into a vertical strip (height > width) via 90-deg rotation
    target = cv2.warpPerspective(source, matrix, (360, 1000))
    target_markers = [{"centre": transform_points(matrix, item["centre"][None])[0],
                       "corners": transform_points(matrix, item["corners"])} for item in markers[:2]]
    world, raster = points()
    result = structural_marker_registration(source, target, all_markers, target_markers, world, raster)
    assert result is not None
    _, metric = result
    assert metric["primary_raster"] == 1
    assert metric["primary_coverage"] == 1.0
