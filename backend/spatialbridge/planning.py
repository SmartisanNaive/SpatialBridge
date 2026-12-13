"""Image matching and exports for pre-acquisition tasks."""
import csv
import io
import json
from pathlib import Path

import numpy as np

from .mis_sequence import Template, inside, project_pixels
from .registration import detect_markers, load_gray, marker_registration, select_two_markers, transform_points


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
    if len(candidates) > 2:
        raise ValueError('ambiguous')
    markers = select_two_markers(candidates, board.name)
    registration = marker_registration(board, pre, 'planning', source_marker_pair=markers,
                                       allow_reflection=True)
    source = np.concatenate([m['corners'] for m in markers]).reshape(-1, 2) / scale
    gray, scale = load_gray(pre)
    markers = select_two_markers(detect_markers(gray), pre.name)
    target = np.concatenate([m['corners'] for m in markers]).reshape(-1, 2) / scale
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


def coordinates_csv(targets: list, result: dict, prefix: str) -> bytes:
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    writer.writerow(['target', 'pre_x_px', 'pre_y_px', 'board_x_px', 'board_y_px',
                     'stage_x_um', 'stage_y_um'])
    for i, (point, board, stage) in enumerate(zip(targets, result['board'], result['stage'], strict=True)):
        writer.writerow([f"{prefix}{result['ids'][i] if 'ids' in result else i + 1:04d}", *point, *board, *stage])
    return output.getvalue().encode('utf-8-sig')
