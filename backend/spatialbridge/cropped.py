"""Joint registration of acquisition strips cropped across their grid rows.

Complete column spans identify regions and column numbers. Marker anchors place
rows approximately when both row boundaries were cropped out. Such a result
has validated geometry, but must not claim exact spot identity or automatic
coordinate-based spectral values.
"""
from typing import Any

import numpy as np

from .lattice import _polynomial_design, fit_matched_lattice
from .registration import transform_points


def fit_cropped_regions(groups: list[tuple[np.ndarray, np.ndarray, dict[str, Any]]],
                        original: np.ndarray, raster: np.ndarray, world: np.ndarray,
                        base: np.ndarray, marker_world: np.ndarray, marker_after: np.ndarray,
                        pitch: float, spot_size: np.ndarray,
                        image_size: tuple[int, int]) -> dict[str, Any] | None:
    """Match all visible strips, preserving uncertainty in the cropped axis."""
    raster_ids = np.unique(raster)
    if not 2 <= len(raster_ids) <= 8:
        return None
    viable = [item for item in groups if len(item[0]) >= 120 and not item[2].get("cycle_conflicts", 1)]
    if len(viable) < len(raster_ids):
        return None
    observations = sorted(viable[:len(raster_ids)], key=lambda item: float(np.median(item[0][:, 0])))
    grid_to_world = np.vstack([
        np.linalg.lstsq(np.c_[original, np.ones(len(original))], world, rcond=None)[0].T,
        [0., 0., 1.],
    ])
    grid_residual = np.linalg.norm(transform_points(grid_to_world, original) - world, axis=1)
    if np.quantile(grid_residual, .99) > .01 * float(np.min(spot_size)):
        return None
    grid_to_after = base @ grid_to_world
    horizontal = int(np.argmax(np.abs(grid_to_after[0, :2])))
    vertical = 1 - horizontal
    if (abs(grid_to_after[0, horizontal]) < 3 * abs(grid_to_after[1, horizontal]) or
            abs(grid_to_after[1, vertical]) < 3 * abs(grid_to_after[0, vertical])):
        return None
    signs = np.ones(2, dtype=int)
    signs[horizontal] = 1 if grid_to_after[0, horizontal] > 0 else -1
    signs[vertical] = -1 if grid_to_after[1, vertical] > 0 else 1
    expected = sorted(raster_ids, key=lambda key: float(transform_points(
        base, np.mean(world[raster == key], axis=0, keepdims=True))[0, 0]))
    point_blocks, index_blocks, group_labels, column_offsets, region_info = [], [], [], [], []
    for number, (key, (points, indices, _)) in enumerate(zip(expected, observations)):
        # Both cropped edges must touch the image. A complete acquisition edge
        # should use the stricter outline/identity registration path instead.
        if points[:, 1].min() > 2 * pitch or points[:, 1].max() < image_size[1] - 2 * pitch:
            return None
        columns, counts = np.unique(indices[:, 1], return_counts=True)
        dense = columns[counts >= max(8, float(np.median(counts)) * .25)]
        if len(dense) < 12 or len(dense) < .9 * (dense.max() - dense.min() + 1):
            return None
        source_indices = original[raster == key]
        lower, upper = source_indices[:, horizontal].min(), source_indices[:, horizontal].max()
        observed_span = int(dense.max() - dense.min() + 1)
        expected_span = int(upper - lower + 1)
        if abs(observed_span - expected_span) > max(1, expected_span * .01):
            return None
        # Remove sparse texture nodes extending past the real acquisition edge.
        keep = (indices[:, 1] >= dense.min()) & (indices[:, 1] <= dense.max())
        points, indices = points[keep], indices[keep]
        oriented = np.empty_like(indices)
        oriented[:, horizontal] = indices[:, 1] * signs[horizontal]
        oriented[:, vertical] = indices[:, 0] * signs[vertical]
        column_offset = float(lower - oriented[:, horizontal].min())
        point_blocks.append(points)
        index_blocks.append(oriented)
        group_labels.append(np.full(len(points), number, dtype=int))
        column_offsets.append(column_offset)
        region_info.append({"raster": int(key), "observed_nodes": len(points),
                            "complete_axis": "original_x" if horizontal == 0 else "original_y",
                            "observed_columns": observed_span, "sbd_columns": expected_span,
                            "column_offset": int(column_offset), "both_row_edges_cropped": True})

    points = np.concatenate(point_blocks)
    local_indices = np.concatenate(index_blocks)
    labels = np.concatenate(group_labels)
    center = np.mean(points, axis=0)
    scale = np.maximum(np.std(points, axis=0), 1.)
    design = _polynomial_design(points, 2, center, scale)
    anchor_design = _polynomial_design(marker_after, 2, center, scale)
    marker_grid = transform_points(np.linalg.inv(grid_to_world), marker_world)
    # Inverse image->grid derivatives constrain relative region phases. Marker
    # centres set the absolute row origin, with residuals retained as uncertainty.
    system = np.c_[design, -np.eye(len(expected))[labels]]
    anchors = np.c_[anchor_design, np.zeros((len(marker_grid), len(expected)))]
    coefficients = np.linalg.lstsq(np.r_[system, anchors], np.r_[local_indices, marker_grid], rcond=None)[0]
    estimated_offsets = coefficients[design.shape[1]:]
    offsets = np.empty_like(estimated_offsets)
    offsets[:, horizontal] = column_offsets
    origin = float(np.rint(estimated_offsets[0, vertical]))
    offsets[:, vertical] = origin + np.rint(estimated_offsets[:, vertical] - estimated_offsets[0, vertical])
    indexed = local_indices + offsets[labels]
    world_blocks, matched_points, matched_indices = [], [], []
    matched_total = 0
    for number, key in enumerate(expected):
        selected = raster == key
        source_original, source_world = original[selected], world[selected]
        lookup = {tuple(value): i for i, value in enumerate(np.rint(source_original).astype(int))}
        block = labels == number
        local_matches = [(i, lookup[tuple(value)]) for i, value in enumerate(np.rint(indexed[block]).astype(int))
                         if tuple(value) in lookup]
        if len(local_matches) < 120:
            return None
        optical_index, sbd_index = np.asarray(local_matches, dtype=int).T
        world_blocks.append(source_world[sbd_index])
        matched_points.append(points[block][optical_index])
        matched_indices.append(indexed[block][optical_index])
        matched_total += len(local_matches)
        region_info[number]["row_offset_estimate"] = int(offsets[number, vertical])
        region_info[number]["matched_nodes"] = len(local_matches)
    if matched_total / len(points) < .97:
        return None
    alignment = {"signs": signs.tolist(), "offset": offsets[0].astype(int).tolist(),
                 "overlap_fraction": matched_total / len(points), "orientation_resolved": False,
                 "orientation_margin_nodes": 0, "region_assignment_resolved": True,
                 "translation_resolved": False, "partial_overlap": True}
    result = fit_matched_lattice(
        np.concatenate(world_blocks), np.concatenate(matched_points), np.concatenate(matched_indices),
        world, base, pitch, spot_size, alignment,
        {"cycle_conflicts": 0, "connected_count": len(points), "region_count": len(expected)},
        len(points), len(original),
    )
    if result is None:
        return None
    marker_errors = anchor_design @ coefficients[:design.shape[1]] - marker_grid
    row_uncertainty = float(np.ceil(np.max(np.abs(marker_errors[:, vertical])) + .5))
    result["identity_validation"] = {
        "resolved": False, "region_assignment_resolved": True, "complete_axis_resolved": True,
        "cropped_axis": "original_x" if vertical == 0 else "original_y",
        "row_offset_uncertainty_steps": max(1., row_uncertainty),
        "marker_residual_steps": marker_errors.tolist(),
        "orientation_assumption": "orientation-preserving board-to-microscopy; cropped rows lack independent identity",
        "automatic_values_enabled": False,
        "reason": "三个区域和完整方向已匹配；被裁掉两侧的方向仍依赖板图标记估计，绝对行号待复核",
    }
    result["regions"] = region_info
    result["mapped_rasters"] = [int(key) for key in expected]
    result["primary_raster"] = int(expected[0])
    result["partial_overlap"] = True
    result["regional_only"] = True
    result["method"] = "joint complete-column spans + connected lattices + board marker row anchors"
    result["seed_name"] = "多个采样区域联合匹配；完整列边界确定区域和列号，板图标记估计裁切方向"
    result["direction_validation"]["evidence"] = result["identity_validation"]["reason"]
    return result
