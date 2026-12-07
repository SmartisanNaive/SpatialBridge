"""Contrast-independent optical alignment from marker hypotheses and shared edges."""
from __future__ import annotations

from itertools import combinations
from typing import Any

import cv2
import numpy as np

from .registration import similarity, transform_points


def _structure(image: np.ndarray) -> np.ndarray:
    gray = cv2.GaussianBlur(image.astype(np.float32), (0, 0), 2)
    edges = cv2.magnitude(cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1))
    return np.minimum(edges / max(float(np.percentile(edges, 98)), 1e-6), 1.0)


def _correlation(first: np.ndarray, second: np.ndarray, mask: np.ndarray) -> float:
    if np.count_nonzero(mask) < 128:
        return 0.0
    a, b = first[mask].astype(float), second[mask].astype(float)
    a -= a.mean()
    b -= b.mean()
    denominator = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(a @ b / denominator) if denominator > 1e-8 else 0.0


def structural_marker_registration(
    source: np.ndarray, target: np.ndarray,
    source_markers: list[dict[str, Any]], target_markers: list[dict[str, Any]],
    source_points: np.ndarray, raster: np.ndarray,
) -> tuple[np.ndarray, dict[str, Any]] | None:
    """Return a coarse optical transform, not a validated spot-coordinate model.

    Marker centres propose scale, region, rotation and reflection. Gradient
    magnitudes distinguish the hypotheses despite inverted optical contrast.
    Marker circles are excluded from scoring: repeated fiducials alone cannot
    establish image identity. Independent spatial bands must agree, and the
    result must clearly beat every other hypothesis. ECC only refines the
    winning coarse affine transform; full lattice validation remains separate.

    All input coordinates use their respective input image's pixel frame.
    """
    if len(source_markers) < 2 or len(target_markers) != 2:
        return None
    scale = min(1.0, 1800 / max(target.shape))
    width, height = max(1, round(target.shape[1] * scale)), max(1, round(target.shape[0] * scale))
    small = cv2.resize(target, (width, height), interpolation=cv2.INTER_AREA)
    target_edges = _structure(small)
    anchors = np.array([item["centre"] for item in target_markers], dtype=float) * scale
    target_size = np.mean([np.sqrt(cv2.contourArea(item["corners"].astype(np.float32)))
                           for item in target_markers]) * scale
    mask = np.ones((height, width), dtype=np.uint8)
    border = max(2, round(height * .05))
    mask[:border] = mask[-border:] = 0
    mask[:, :border] = mask[:, -border:] = 0
    for marker, centre in zip(target_markers, anchors):
        radius = round(np.sqrt(cv2.contourArea(marker["corners"].astype(np.float32))) * scale * 2.5)
        cv2.circle(mask, tuple(np.rint(centre).astype(int)), radius, 0, -1)
    if np.count_nonzero(mask) < 1024:
        return None
    yy, xx = np.indices(mask.shape)
    holdout = (xx // 48 + yy // 48) % 2 == 0
    raster_ids, raster_counts = np.unique(raster, return_counts=True)
    # An independent source validity mask prevents border fill from matching.
    source_valid = np.ones(source.shape, dtype=np.uint8)

    def evaluate(matrix: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
        warped = cv2.warpPerspective(source, matrix, (width, height))
        valid = cv2.warpPerspective(source_valid, matrix, (width, height), flags=cv2.INTER_NEAREST)
        valid = (valid > 0) & (mask > 0)
        edges = _structure(warped)
        score = _correlation(target_edges, edges, valid & holdout)
        return edges, valid, score

    def region(matrix: np.ndarray) -> tuple[int, float] | None:
        points = transform_points(matrix, source_points)
        inside = (np.isfinite(points).all(axis=1) & (points[:, 0] >= 0) & (points[:, 0] < width) &
                  (points[:, 1] >= 0) & (points[:, 1] < height))
        choices = [(int(count), int(key), float(inside[raster == key].mean()))
                   for key, count in zip(raster_ids, raster_counts) if count >= 120]
        eligible = [item for item in choices if item[2] >= .97]
        if not eligible:
            return None
        _, key, coverage = max(eligible)
        return key, coverage

    candidates = []
    for first, second in combinations(source_markers[:24], 2):
        source_anchors = np.array([first["centre"], second["centre"]], dtype=float)
        source_size = np.mean([np.sqrt(cv2.contourArea(item["corners"].astype(np.float32)))
                               for item in (first, second)])
        magnification = np.linalg.norm(anchors[1] - anchors[0]) / max(
            float(np.linalg.norm(source_anchors[1] - source_anchors[0])), 1e-9)
        if not .65 <= magnification * source_size / max(float(target_size), 1e-9) <= 1.5:
            continue
        for reverse in (False, True):
            for reflected in (False, True):
                reflection = np.diag([-1.0 if reflected else 1.0, 1.0, 1.0])
                paired = anchors[::-1] if reverse else anchors
                seed = similarity(transform_points(reflection, source_anchors), paired) @ reflection
                selected = region(seed)
                if selected is None:
                    continue
                _, valid, score = evaluate(seed)
                if np.count_nonzero(valid) < np.count_nonzero(mask) * .75:
                    continue
                candidates.append((score, seed, source_anchors, paired, selected, reflected))
    candidates.sort(key=lambda item: item[0], reverse=True)
    if not candidates:
        return None
    score, seed, source_anchors, paired, selected, reflected = candidates[0]
    runner_up = candidates[1][0] if len(candidates) > 1 else 0.0
    if score < .20 or score - runner_up < .08:
        return None
    edges, valid, _ = evaluate(seed)
    # The optimisation and acceptance scores use disjoint spatial tiles.
    training = (valid & ~holdout).astype(np.uint8)
    matrix = seed
    refined = False
    try:
        _, warp = cv2.findTransformECC(
            target_edges, edges, np.eye(2, 3, dtype=np.float32), cv2.MOTION_AFFINE,
            (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 80, 1e-5), training, 5,
        )
        correction = np.linalg.inv(np.vstack([warp, [0.0, 0.0, 1.0]]))
        singular = np.linalg.svd(correction[:2, :2], compute_uv=False)
        proposal = correction @ seed
        proposed_edges, proposed_valid, proposed_score = evaluate(proposal)
        movement = np.linalg.norm(transform_points(proposal, source_anchors) - paired, axis=1)
        if (np.linalg.det(correction[:2, :2]) > 0 and np.all((singular > .85) & (singular < 1.15))
                and movement.max() <= target_size * .35 and proposed_score >= score
                and np.count_nonzero(proposed_valid) >= np.count_nonzero(mask) * .75
                and region(proposal) is not None):
            matrix, edges, valid, score = proposal, proposed_edges, proposed_valid, proposed_score
            refined = True
    except (cv2.error, np.linalg.LinAlgError):
        pass
    # Reject an accidental match confined to a single object or small patch.
    regional = []
    for left, right in zip(np.linspace(0, width, 7).astype(int)[:-1],
                           np.linspace(0, width, 7).astype(int)[1:]):
        band = valid[:, left:right] & holdout[:, left:right]
        regional.append(_correlation(target_edges[:, left:right], edges[:, left:right], band))
    if sum(value >= .15 for value in regional) < 3:
        return None
    selected = region(matrix)
    assert selected is not None
    full_matrix = np.diag([1 / scale, 1 / scale, 1.0]) @ matrix
    return full_matrix, {
        "primary_raster": selected[0], "primary_coverage": selected[1],
        "structural_correlation": float(score), "runner_up_correlation": float(runner_up),
        "hypothesis_margin": float(candidates[0][0] - runner_up),
        "regional_correlations": regional, "candidate_count": len(candidates),
        "reflection": bool(reflected), "affine_refined": refined,
        "marker_count": 2, "coordinate_order": "xy",
        "validation": "shared gradient structure outside markers; held-out tiles and spatial bands",
        "precision": "coarse optical alignment; spot identity requires lattice validation",
    }
