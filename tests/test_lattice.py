import numpy as np

from spatialbridge.lattice import _linear_model_matrix, evaluate_coordinate_model, fit_optical_lattice, match_outline


def test_normalized_coordinate_model_preserves_xy_and_degree_terms():
    model = {
        "model_type": "normalized_polynomial",
        "degree": 2,
        "term_order": ["1", "x", "y", "x2", "xy", "y2"],
        "normalization": {"center": [10.0, 20.0], "scale": [10.0, 20.0]},
        "coefficients": [
            [100.0, 200.0], [10.0, 0.0], [0.0, 20.0],
            [1.0, 0.0], [0.0, 0.0], [0.0, -2.0],
        ],
    }
    result = evaluate_coordinate_model(model, np.array([[10.0, 20.0], [20.0, 40.0]]))

    assert np.allclose(result, [[100.0, 200.0], [111.0, 218.0]])


def test_linear_matrix_matches_normalized_coordinate_model():
    model = {
        "degree": 1,
        "normalization": {"center": [12345.0, -220.0], "scale": [300.0, 7.0]},
        "coefficients": [[100.0, 200.0], [10.0, 4.0], [-6.0, 20.0]],
    }
    points = np.array([[12345.0, -220.0], [12425.0, -218.0], [12000.0, -230.0]])
    matrix = _linear_model_matrix(model)
    homogeneous = np.column_stack((points, np.ones(len(points))))
    assert np.allclose((matrix @ homogeneous.T).T[:, :2], evaluate_coordinate_model(model, points))


def test_match_outline_records_resolved_mirror_and_sparse_cells():
    # The second axis is intentionally reversed and the lower edge is sparse;
    # a rectangular completion would lose this evidence.
    original = np.array([[x, y] for x in range(20) for y in range(30)
                         if y >= (x // 3) and y < 28 - (x % 5)], dtype=int)
    recovered = (original * np.array([1, -1])) + np.array([7, 11])
    result = match_outline(recovered, original)

    assert result is not None
    assert result["orientation_resolved"]
    assert result["signs"] == [1, -1]
    assert result["sparse_outline_preserved"]


def test_partial_rectangle_does_not_invent_an_absolute_grid_offset():
    original = np.array([[x, y] for x in range(50) for y in range(70)])
    crop = np.array([[x, y] for x in range(12) for y in range(20)])
    result = match_outline(crop, original, allow_partial=True)

    assert result["overlap_fraction"] == 1
    assert not result["translation_resolved"]
    assert not result["orientation_resolved"]


def test_partial_translation_is_ambiguous_even_when_direction_is_unique():
    pattern = np.array([[x, y] for x in range(20) for y in range(30)
                        if y >= x // 3 and y < 28 - x % 5])
    original = np.concatenate([pattern, pattern + [40, 0]])
    result = match_outline(pattern, original, allow_partial=True)

    assert result["overlap_fraction"] == 1
    assert not result["translation_resolved"]
    assert result["orientation_margin_nodes"] == 0


def test_small_identifiable_crop_fits_without_extrapolating_full_sbd():
    rng = np.random.default_rng(42)
    original = np.array([[x, y] for x in range(50) for y in range(70)])
    original = original[rng.random(len(original)) > .25]
    visible = ((original[:, 0] >= 12) & (original[:, 0] <= 29) &
               (original[:, 1] >= 15) & (original[:, 1] <= 39))
    crop = original[visible]
    world = original.astype(float) * 20
    points = np.column_stack((crop[:, 1] * 20 + 100, 900 - crop[:, 0] * 20)).astype(float)
    indices = crop * [1, -1] + [7, 11]
    recovered = (points, indices, {"cycle_conflicts": 0, "connected_count": len(points)})
    base = np.array([[0., 1., 100.], [-1., 0., 900.], [0., 0., 1.]])
    result = fit_optical_lattice(
        np.zeros((2, 2), dtype=np.uint8), 1, 20, original, np.zeros(len(original), dtype=int),
        world, base, 0, np.array([20., 20.]), allow_partial=True, recovered=recovered,
    )

    assert len(crop) < len(original) * .25
    assert result is not None
    assert result["optical_validation"]["passed"]
    assert result["direction_validation"]["resolved"]
    assert np.allclose(result["coordinate_model_points"][visible], points, atol=1e-6)
    # Only the observed domain receives spot IDs; unseen SBD regions stay unmapped.
    assert np.isnan(result["coordinate_model_points"][~visible]).all()
