"""Calibrated, marker-free search for shared dark strokes in a larger scan."""
from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from .calibration import png_calibration
from .registration import load_gray

Peak = tuple[float, float, bool, np.ndarray]


def _strokes(gray: np.ndarray, radius: float) -> np.ndarray:
    """Local contrast normalization keeps the scanner's bright margins from dominating."""
    image = gray.astype(np.float32)
    detail = cv2.GaussianBlur(image, (0, 0), 3 * radius) - cv2.GaussianBlur(image, (0, 0), .55 * radius)
    power = cv2.GaussianBlur(detail * detail, (0, 0), 3 * radius)
    return np.clip(detail / np.sqrt(power + 4), -2, 2)


def _rotation(angle: float, mirror: bool) -> np.ndarray:
    matrix = cv2.getRotationMatrix2D((0, 0), angle, 1.)[:, :2]
    if mirror:
        matrix[:, 1] *= -1
    return matrix


def _rotate(image: np.ndarray, angle: float, mirror: bool) -> np.ndarray:
    size = np.array(image.shape[:2][::-1])
    rotation = _rotation(angle, mirror)
    extent = np.ceil(np.abs(rotation) @ size - 1e-8).astype(int)
    shift = (extent - 1 - rotation @ (size - 1)) / 2
    return cv2.warpAffine(image, np.column_stack((rotation, shift)), tuple(extent))


def _peaks(board: np.ndarray, template: np.ndarray, angle: float, mirror: bool,
           center: np.ndarray | None = None, radius: float = 0) -> Iterator[Peak]:
    rotated = _rotate(template, angle, mirror)
    size = np.array(rotated.shape[::-1])
    start = np.zeros(2, int)
    end = np.array(board.shape[::-1])
    if center is not None:
        start = np.maximum(start, np.floor(center - size / 2 - radius).astype(int))
        end = np.minimum(end, np.ceil(center + size / 2 + radius).astype(int))
    if np.any(end - start < size):
        return
    region = board[start[1]:end[1], start[0]:end[0]]
    scores = cv2.matchTemplate(region, rotated, cv2.TM_CCOEFF_NORMED)
    gap = max(1, min(size) // 2)
    for _ in range(3 if center is None else 1):
        _, score, _, (x, y) = cv2.minMaxLoc(scores)
        if score <= 0:
            break
        yield score, angle % 360, mirror, start + (x, y) + (size - 1) / 2
        scores[max(0, y - gap):y + gap + 1, max(0, x - gap):x + gap + 1] = 0


def _distinct(peaks: Iterable[Peak], distance: float, limit: int) -> list[Peak]:
    kept = []
    for peak in sorted(peaks, key=lambda p: p[0], reverse=True):
        _, angle, mirror, center = peak
        if any(mirror == m and abs((angle - a + 180) % 360 - 180) < 12
               and np.linalg.norm(center - c) < distance for _, a, m, c in kept):
            continue
        kept.append(peak)
        if len(kept) == limit:
            break
    return kept


def search(crop: np.ndarray, board: np.ndarray, size: tuple[int, int]) -> list[Peak]:
    """Return scored transforms in board working pixels. Size is the calibrated footprint."""
    if min(size) < 32 or max(size) > max(board.shape) * 1.42 or min(size) > min(board.shape):
        raise ValueError('Calibrated footprint is too small or too large for this scan')
    template = cv2.resize(crop, size, interpolation=cv2.INTER_AREA)
    # Ignore black padding along the microscope mosaic edges.
    border = np.ones_like(template, bool)
    margin = max(1, round(min(size) * .06))
    border[margin:-margin, margin:-margin] = False
    template[border & (template < 12)] = np.median(template)
    radius = min(10., max(1., min(size) / 31))
    template = _strokes(template, radius)
    if template.std() < .05:
        raise ValueError('Insufficient structure in crop')
    field = _strokes(board, radius)
    step = max(1, min(round(max(board.shape) / 1200), min(size) // 32))
    small = cv2.resize(field, None, fx=1 / step, fy=1 / step, interpolation=cv2.INTER_AREA)
    patch = cv2.resize(template, None, fx=1 / step, fy=1 / step, interpolation=cv2.INTER_AREA)
    peaks = (p for mirror in (False, True) for angle in range(0, 360, 6)
             for p in _peaks(small, patch, angle, mirror))
    coarse = _distinct(peaks, min(size) * .35 / step, 10)
    refined = []
    for _, angle, mirror, center in coarse:
        origin = (center + .5) * step - .5
        choices = [p for a in range(angle - 4, angle + 5)
                   for p in _peaks(field, template, a, mirror, origin, max(3 * step, min(size) * .08))]
        if choices:
            best = max(choices, key=lambda p: p[0])
            for offset in (-.75, -.5, -.25, .25, .5, .75):
                choices.extend(_peaks(field, template, best[1] + offset, mirror, best[3], 2 * step))
            refined.append(max(choices, key=lambda p: p[0]))
    if not refined:
        raise ValueError('No positive match within scan')
    return _distinct(refined, min(size) * .35, 5)


def _metadata(path: Path) -> tuple[np.ndarray, dict]:
    with Image.open(path) as image:
        calibration = png_calibration(image) if image.format == 'PNG' else None
        size = np.array(image.size)
    if not calibration:
        raise ValueError(f'{path.name} requires a calibrated PNG')
    if not np.isclose(calibration['pixel_size_x_um'], calibration['pixel_size_y_um'], rtol=1e-5, atol=0):
        raise ValueError('Markerless similarity search requires square pixels')
    return size, calibration


def _fit(crop_path: Path, board_path: Path) -> tuple[dict, np.ndarray, np.ndarray, float, float]:
    size, source = _metadata(crop_path)
    scan_size, target = _metadata(board_path)
    scale = source['pixel_size_x_um'] / target['pixel_size_x_um']
    footprint = size * scale
    if not np.all(np.isfinite(footprint)) or min(footprint) < 32 or max(footprint) > np.linalg.norm(scan_size):
        raise ValueError('Incompatible pixel calibration')
    # Bound both the long axis and the cost of rotating a large template.
    factor = min(1., 6000 / max(scan_size), 768 / max(footprint))
    board, shrink = load_gray(board_path, max(1, round(scan_size[0] * factor)))
    crop, ratio = load_gray(crop_path, max(1, round(size[0] * min(1., 1200 / max(size)))))
    matches = search(crop, board, tuple(np.rint(footprint * shrink).astype(int)))
    candidates = []
    for score, angle, mirror, center in matches:
        xy = (center + .5) / shrink - .5
        linear = _rotation(angle, mirror) * scale
        matrix = np.column_stack((linear, xy - linear @ ((size - 1) / 2)))
        candidates.append(dict(score=score, center_xy=xy.tolist(), angle_deg=angle, flip_y=mirror,
                               crop_to_board_px=matrix.tolist()))
    gap = candidates[0]['score'] - candidates[1]['score'] if len(candidates) > 1 else None
    report = dict(crop=crop_path.name, board=board_path.name, crop_size=size.tolist(), board_size=scan_size.tolist(),
                crop_calibration=source, board_calibration=target, scale=scale, score_gap=gap,
                status='review_required', candidates=candidates)
    return report, crop, board, ratio, shrink


def fit_markerless(crop_path: Path, board_path: Path) -> dict:
    """Rank candidate similarities from original crop pixels to original board pixels."""
    return _fit(crop_path, board_path)[0]


def write_fit(crop_path: Path, board_path: Path, output: Path) -> dict:
    """Export candidates plus a board-oriented local overlay for visual inspection."""
    if output.exists():
        raise FileExistsError(f'Choose a new output directory: {output}')
    report, crop, board, ratio, shrink = _fit(crop_path, board_path)
    best = report['candidates'][0]
    size = np.array(report['crop_size'])
    center = (np.array(best['center_xy']) + .5) * shrink - .5
    side = round(np.linalg.norm(size) * report['scale'] * shrink * 1.15)
    patch = cv2.getRectSubPix(board, (side, side), tuple(center.astype(float)))
    linear = np.array(best['crop_to_board_px'])[:, :2] * shrink / ratio
    matrix = np.column_stack((linear, (side - 1) / 2 - linear @ ((np.array(crop.shape[::-1]) - 1) / 2)))
    ink = np.clip((np.median(crop) - crop.astype(float)) / 120, 0, 1)
    margin = max(1, round(min(crop.shape) * .06))
    padding = crop < 12
    padding[margin:-margin, margin:-margin] = False
    ink[padding] = 0
    alpha = cv2.warpAffine(ink, matrix, (side, side))
    enhanced = np.clip(150 - 65 * _strokes(patch, max(1, side / 60)), 0, 255).astype(np.uint8)
    blend = .6 * alpha[:, :, None]
    overlay = (enhanced[:, :, None] * (1 - blend) + np.array([80, 185, 255]) * blend).astype(np.uint8)
    output.mkdir(parents=True, exist_ok=False)
    for name, image in [('scan', patch), ('enhanced', enhanced), ('ink', (alpha * 255).astype(np.uint8)),
                        ('overlay', overlay)]:
        if not cv2.imwrite(str(output / f'{name}.png'), image):
            raise OSError(f'Could not write {name}.png')
    (output / 'fit.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    return report
