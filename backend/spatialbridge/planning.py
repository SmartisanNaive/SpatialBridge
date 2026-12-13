"""Pre-acquisition coordinates in native image pixels (xy) and TeachPoint units."""
from __future__ import annotations

import csv
import io
import math
import xml.etree.ElementTree as ET
from copy import deepcopy
from pathlib import Path

import numpy as np

from .registration import detect_markers, load_gray, marker_registration, select_two_markers, transform_points


def affine(source: np.ndarray, destination: np.ndarray) -> np.ndarray:
    design = np.column_stack((source, np.ones(len(source))))
    coefficients, _, rank, _ = np.linalg.lstsq(design, destination, rcond=None)
    matrix = np.vstack((coefficients.T, [0., 0., 1.]))
    if rank < 3 or np.linalg.cond(matrix[:2, :2]) > 1e8:
        raise ValueError('degenerate')
    return matrix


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


def inside(points: np.ndarray, size: list[int]) -> np.ndarray:
    return ((points >= 0) & (points < size)).all(axis=-1)


def overlapping_spots(stage: np.ndarray, enabled: np.ndarray, diameter: float) -> list[int]:
    """Find targets with a nearer neighbour than the beam diameter, in stage units."""
    buckets = {}
    conflicts = set()
    for i in np.flatnonzero(enabled).tolist():
        x, y = stage[i]
        cell = math.floor(x / diameter), math.floor(y / diameter)
        buckets.setdefault(cell, []).append(i)
    for (cx, cy), indices in buckets.items():
        neighbours = [buckets.get((cx + dx, cy + dy), ())
                      for dx in (-1, 0, 1) for dy in (-1, 0, 1)]
        for i in indices:
            if any(i != j and math.dist(stage[j], stage[i]) < diameter - 1e-9
                   for bucket in neighbours for j in bucket):
                conflicts.add(i)
    return sorted(conflicts)


class Template:
    def __init__(self, path: Path):
        raw = path.read_bytes()
        if b'\x00' in raw or b'<!DOCTYPE' in raw.upper():
            raise ValueError('template')
        parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True, insert_pis=True))
        self.root = ET.fromstring(raw, parser=parser)
        self.image = (self.root.findtext('ImageFile') or '').strip()
        if self.root.tag != 'ImagingSequence' or not self.image:
            raise ValueError('template')
        texts = (node.text or '' for node in self.root.findall('TeachPoint'))
        pairs = np.array([[[float(v) for v in point.split(',')] for point in text.split(';')]
                          for text in texts])
        if pairs.shape[1:] != (2, 2) or len(pairs) < 3 or not np.isfinite(pairs).all():
            raise ValueError('template')
        self.teach = pairs[:, 0]
        self.stage = affine(self.teach, pairs[:, 1])
        self.areas = self.root.findall('Area')
        self.prototype = next((a for a in self.areas if a.findtext('Raster') and a.findtext('Method')), None)

    def outlines(self) -> list:
        outlines = []
        for area in self.areas:
            try:
                points = [tuple(map(float, node.text.split(','))) for node in area.findall('Point') if node.text]
            except ValueError:
                continue
            if not all(len(p) == 2 and all(map(math.isfinite, p)) for p in points):
                continue
            if area.get('Type') == '0' and len(points) == 2:
                (x, y), (u, v) = points
                outlines.append([(x, y), (u, y), (u, v), (x, v)])
            elif area.get('Type') == '3' and len(points) >= 3:
                outlines.append(points)
        return outlines

    def describe(self) -> dict:
        return dict(image=self.image, teach=self.teach.tolist(), areaCount=len(self.areas),
                    outlines=self.outlines(),
                    raster=self.prototype.findtext('Raster') if self.prototype is not None else None,
                    method=self.prototype.findtext('Method') if self.prototype is not None else self.root.findtext('Method'))

    def project(self, pairs: list, targets: list, pre: list[int], board: list[int],
                side: float | None, diameter: float | None,
                raster: tuple[int, int] | None = None, enabled: list[bool] | None = None) -> dict:
        landmarks = np.array(pairs, dtype=float)
        points = np.array(targets, dtype=float).reshape(-1, 2)
        if len(landmarks) < 3:
            raise ValueError('degenerate')
        if not (inside(landmarks[:, 0], pre).all() and inside(landmarks[:, 1], board).all()
                and inside(points, pre).all() and inside(self.teach, board).all()):
            raise ValueError('bounds')
        optical = affine(landmarks[:, 0], landmarks[:, 1])
        pixels = transform_points(optical, points) if len(points) else points
        stage = transform_points(self.stage, pixels) if len(points) else points
        active = np.ones(len(points), dtype=bool) if enabled is None else np.asarray(enabled, dtype=bool)
        result = dict(overlaps=[], invalidRegions=[], prePolygons=[], board=pixels.tolist(), stage=stage.tolist(), valid=inside(pixels, board).tolist(),
                      polygons=[], regionsValid=False, footprints=None)
        if diameter:
            result['overlaps'] = overlapping_spots(stage, active, diameter)
            # A circular physical footprint becomes an ellipse under an affine map.
            result['footprints'] = [(np.linalg.inv(m[:2, :2]) * (diameter / 2)).tolist()
                                    for m in (self.stage @ optical, self.stage)]
        # Default to one raster interval per axis, in stage coordinates.
        size = (side, side) if side is not None else raster
        if size and active.any():
            offsets = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]]) * (np.asarray(size) / 2)
            polygons = np.rint(pixels[:, None] + offsets @ np.linalg.inv(self.stage[:2, :2]).T)
            edges = np.roll(polygons, -1, axis=1) - polygons
            turns = edges[:, :, 0] * np.roll(edges[:, :, 1], -1, axis=1) - \
                edges[:, :, 1] * np.roll(edges[:, :, 0], -1, axis=1)
            convex = (turns > 0).all(axis=1) | (turns < 0).all(axis=1)
            _, inverse, counts = np.unique(polygons[active].reshape(-1, 8), axis=0,
                                          return_inverse=True, return_counts=True)
            duplicate = np.zeros(len(points), dtype=bool)
            duplicate[active] = counts[inverse.ravel()] > 1
            # Rounding can move a small region off the requested target.
            delta = pixels[:, None] - polygons
            cross = edges[:, :, 0] * delta[:, :, 1] - edges[:, :, 1] * delta[:, :, 0]
            centered = (cross > 0).all(axis=1) | (cross < 0).all(axis=1)
            valid = convex & centered & ~duplicate & inside(polygons, board).all(axis=1)
            result['invalidRegions'] = np.flatnonzero(active & ~valid).tolist()
            result['regionsValid'] = not result['invalidRegions']
            micro = transform_points(np.linalg.inv(optical), polygons.reshape(-1, 2))
            result['prePolygons'] = micro.reshape(-1, 4, 2).tolist()
            result['polygons'] = polygons.tolist()
        return result

    def draft(self, result: dict, raster: tuple[int, int], append: bool, prefix: str) -> bytes:
        """Use measurement polygons even with an empty calibrated sequence."""
        method = (self.prototype if self.prototype is not None else self.root).findtext('Method')
        if not method or not method.strip() or not result['regionsValid']:
            raise ValueError('regions')
        root = deepcopy(self.root)
        index = len(root)
        if self.areas and not append:
            index = list(root).index(root.find('Area'))
            for area in root.findall('Area'):
                root.remove(area)
        used = {node.get('Name') for node in root if node.tag in ('Area', 'ROI')}
        for i, polygon in enumerate(result['polygons']):
            name = f"{prefix}{result['ids'][i] if 'ids' in result else i + 1:04d}"
            if name in used:
                raise ValueError('collision')
            if self.prototype is not None:
                area = deepcopy(self.prototype)
                for point in area.findall('Point'):
                    area.remove(point)
            else:
                area = ET.Element('Area', Enabled='0', ShowSpectra='0', SpectrumColor='#008080')
                ET.SubElement(area, 'Raster')
                ET.SubElement(area, 'Method').text = method
            area.set('Type', '3')
            area.set('Name', name)
            area.find('Raster').text = f'{raster[0]},{raster[1]}'
            for x, y in polygon:
                ET.SubElement(area, 'Point').text = f'{int(x)},{int(y)}'
            root.insert(index + i, area)
        return ET.tostring(root, encoding='utf-8', xml_declaration=True, short_empty_elements=False)


def coordinates_csv(targets: list, result: dict, prefix: str) -> bytes:
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    writer.writerow(['target', 'pre_x_px', 'pre_y_px', 'board_x_px', 'board_y_px',
                     'stage_x_um', 'stage_y_um'])
    for i, (point, board, stage) in enumerate(zip(targets, result['board'], result['stage'], strict=True)):
        writer.writerow([f"{prefix}{result['ids'][i] if 'ids' in result else i + 1:04d}", *point, *board, *stage])
    return output.getvalue().encode('utf-8-sig')
