"""Image matching and exports for pre-acquisition tasks."""
import csv
import io
import json
from itertools import permutations
from pathlib import Path

import cv2
import numpy as np

from .mis_sequence import Template, inside, project_pixels
from .registration import (detect_markers, load_gray, marker_registration, select_two_markers,
                           similarity, transform_points)


def select_hinted_markers(candidates: list[dict], hints: np.ndarray) -> list[dict]:
    """Accept clicks near two distinct detected holes. Never snap across the plate."""
    picked = []
    for point in hints:
        if not candidates:
            raise ValueError('markers')
        marker = min(candidates, key=lambda m: np.linalg.norm(point - m['centre']))
        radius = np.linalg.norm(marker['corners'] - marker['centre'], axis=1).max()
        if np.linalg.norm(point - marker['centre']) > 2 * radius or any(marker is m for m in picked):
            raise ValueError('markers')
        picked.append(marker)
    return picked


def _ring_patch(image: np.ndarray, centre: np.ndarray, axes: np.ndarray) -> np.ndarray:
    """Sample only a marker neighbourhood, in a common frame with a 64 px hole."""
    mapping = np.column_stack((axes, centre - axes @ [86, 86]))
    patch = cv2.warpAffine(image, mapping, (173, 173), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                           borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    return cv2.GaussianBlur(patch, (0, 0), .8) - cv2.GaussianBlur(patch, (0, 0), 3)


def _ring_match(board: np.ndarray, candidates: list[dict], pre: np.ndarray, markers: list[dict],
                board_scale: float, pre_scale: float) -> list | None:
    """Resolve repeated fiducials with independent texture evidence at both ends."""
    if len(markers) != 2 or not 2 <= len(candidates) <= 24:
        return None
    centres = np.array([m['centre'] for m in markers])
    corners = np.array([m['corners'] for m in markers])
    side = np.mean([np.sqrt(cv2.contourArea(c.astype(np.float32))) for c in corners])
    # Exclude both the square rim and the outer circle: their shapes repeat.
    y, x = np.mgrid[-80:81, -80:81]
    radius = np.hypot(x, y)
    mask = ((radius >= 55) & (radius <= 75)).astype(np.uint8)
    textures = [_ring_patch(pre, c, np.eye(2) * side / 64)[6:-6, 6:-6] for c in centres]
    # Normalized correlation is unreliable on featureless rings.
    if any(texture[mask > 0].std() < 1 for texture in textures):
        return None
    hypotheses = []
    for pair in permutations(candidates, 2):
        plate = np.array([m['centre'] for m in pair])
        plate_corners = np.array([m['corners'] for m in pair])
        for flip in (1, -1):
            reflection = np.diag([1., flip, 1.])
            matrix = similarity(transform_points(reflection, centres), plate) @ reflection
            axes = matrix[:2, :2] * (side / 64)
            span = np.linalg.norm(axes[:, 0]) * 64
            predicted = transform_points(matrix, corners.reshape(-1, 2)).reshape(2, 4, 2)
            distances = np.linalg.norm(predicted[:, :, None] - plate_corners[:, None], axis=-1)
            if distances.min(axis=2).max() > .18 * span:
                continue
            indices = distances.argmin(axis=2)
            if any(len(set(row)) != 4 for row in indices):
                continue
            scores = []
            for centre, texture in zip(plate, textures, strict=True):
                patch = _ring_patch(board, centre, axes)
                if patch[6:-6, 6:-6][mask > 0].std() < 1:
                    break
                # Allow small centre errors. Both rings must share contrast polarity.
                corr = cv2.matchTemplate(patch, texture, cv2.TM_CCORR_NORMED, mask=mask)
                corr[~np.isfinite(corr)] = 0
                scores.append((float(corr.max()), float(-corr.min())))
            if len(scores) != 2:
                continue
            score = max(np.min(scores, axis=0))
            matched = plate_corners[np.arange(2)[:, None], indices]
            hypotheses.append((score, matched))
    hypotheses.sort(key=lambda item: item[0], reverse=True)
    if not hypotheses or hypotheses[0][0] < .30:
        return None
    if len(hypotheses) > 1 and hypotheses[0][0] - hypotheses[1][0] < .10:
        return None
    return np.stack((corners.reshape(-1, 2) / pre_scale,
                     hypotheses[0][1].reshape(-1, 2) / board_scale), axis=1).tolist()


def automatic_pairs(pre: Path, board: Path, window: tuple | None, hints: tuple | None = None) -> list:
    """Match observed corners, optionally restricting board markers to the current view."""
    gray, scale = load_gray(board)
    candidates = detect_markers(gray)
    if window:
        left, top, right, bottom = np.array(window) * scale
        candidates = [m for m in candidates if left <= m['centre'][0] <= right
                      and top <= m['centre'][1] <= bottom]
    if hints:
        candidates = select_hinted_markers(candidates, np.asarray(hints) * scale)
    if len(candidates) < 2:
        raise ValueError('markers')
    pre_gray, pre_scale = load_gray(pre)
    pre_markers = detect_markers(pre_gray)
    if len(pre_markers) > 2:
        pre_markers = select_two_markers(pre_markers, pre.name)
    matched = _ring_match(gray, candidates, pre_gray, pre_markers, scale, pre_scale)
    if matched is not None:
        return matched
    if len(candidates) > 2:
        scores = [float(marker['score']) for marker in candidates if np.isfinite(marker.get('score', np.nan))]
        best_score = max(scores, default=1.0)
        quality_floor = max(0.45, 0.72 * best_score)
        reliable_count = sum(float(marker.get('score', 1.0)) >= quality_floor for marker in candidates)
        if reliable_count == len(candidates):
            raise ValueError('ambiguous')
        candidates = select_two_markers(candidates, board.name)
    markers = select_two_markers(candidates, board.name)
    registration = marker_registration(board, pre, 'planning', source_marker_pair=markers,
                                       allow_reflection=True)
    source = np.concatenate([m['corners'] for m in markers]).reshape(-1, 2) / scale
    markers = select_two_markers(pre_markers, pre.name)
    target = np.concatenate([m['corners'] for m in markers]).reshape(-1, 2) / pre_scale
    predicted = transform_points(np.asarray(registration.matrix), source)
    indices = np.linalg.norm(predicted[:, None] - target, axis=2).argmin(axis=1)
    if len(set(indices)) != len(source):
        raise ValueError('markers')
    return np.stack((target[indices], source), axis=1).tolist()


def pixel_preview(pairs: list, targets: list, info: dict) -> dict:
    _, _, pixels = project_pixels(pairs, targets, info['pre'], info['board'])
    return dict(board=pixels.tolist(), valid=inside(pixels, info['board']).tolist(), stage=[],
                overlaps=[], invalidRegions=[], idealOffsets=None, prePolygons=[], polygons=[],
                regionsValid=False, footprints=None)


def python_script(template: Template, info: dict, plan) -> bytes:
    config = dict(digest=template.digest, pre=info['pre'], board=info['board'], pairs=plan.pairs,
                  targets=[[t.id, *t.position] for t in plan.targets if t.enabled],
                  raster=plan.raster, side=plan.side, diameter=plan.diameter,
                  append=plan.append, prefix=plan.prefix)
    source = Path(__file__).with_name('mis_sequence.py').read_text(encoding='utf-8')
    payload = json.dumps(config, allow_nan=False, separators=(',', ':'))
    return source.replace('CONFIG = None', f'CONFIG = json.loads({payload!r})', 1).encode('utf-8')


def coordinates_csv(rows: list, result: dict, plan, samples: bool = False) -> bytes:
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    coordinates = ['pre_x_px', 'pre_y_px', 'board_x_px', 'board_y_px', 'stage_x_um', 'stage_y_um']
    offsets = result.get('sampleOffsets')
    count = len(offsets['stage']) if offsets else 1
    metadata = ['strategy', 'point_count', 'diameter_um', 'step_um', 'name', 'group'] if offsets else []
    detail = ['point_id', 'row', 'col', 'is_center'] if samples else []
    writer.writerow(['target', *coordinates, *metadata, *detail])
    for target, board, stage in zip(rows, result['board'], result['stage'], strict=True):
        label = f'{plan.prefix}{target.id:04d}'
        centers = [*target.position, *board, *stage]
        # Keep user-provided labels as text in spreadsheet applications.
        labels = ["'" + v if v.lstrip().startswith(('=', '+', '-', '@')) else v for v in (target.name, target.group)]
        values = [plan.strategy, count, plan.gridDiameter, plan.grid_step, *labels] if offsets else []
        if not samples:
            writer.writerow([label, *centers, *values])
            continue
        for index in range(count):
            delta = [v for role in ('pre', 'board', 'stage') for v in offsets[role][index]]
            point = [a + b for a, b in zip(centers, delta, strict=True)]
            writer.writerow([label, *point, *values, f'P{index + 1:02d}', index // 3 + 1,
                             index % 3 + 1, index == count // 2])
    return output.getvalue().encode('utf-8-sig')
