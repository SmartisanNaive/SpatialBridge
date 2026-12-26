# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2.0"]
# ///
"""Pre-acquisition coordinates in native image pixels (xy) and TeachPoint units."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import xml.etree.ElementTree as ET
from copy import deepcopy
from pathlib import Path

import numpy as np

# This file also ships as a standalone script with a JSON configuration.
CONFIG = None


def transform_points(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    return points @ matrix[:2, :2].T + matrix[:2, 2]


def affine(source: np.ndarray, destination: np.ndarray) -> np.ndarray:
    design = np.column_stack((source, np.ones(len(source))))
    coefficients, _, rank, _ = np.linalg.lstsq(design, destination, rcond=None)
    matrix = np.vstack((coefficients.T, [0., 0., 1.]))
    if rank < 3 or np.linalg.cond(matrix[:2, :2]) > 1e8:
        raise ValueError('degenerate')
    return matrix


def inside(points: np.ndarray, size: list[int]) -> np.ndarray:
    return ((points >= 0) & (points < size)).all(axis=-1)


def overlapping_spots(stage: np.ndarray, enabled: np.ndarray, diameter: float, group_size: int = 1) -> list[int]:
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
            if any(i // group_size != j // group_size and
                   math.dist(stage[j], stage[i]) < diameter - 1e-9
                   for bucket in neighbours for j in bucket):
                conflicts.add(i // group_size)
    return sorted(conflicts)


def project_pixels(pairs: list, targets: list, pre: list[int], board: list[int]):
    landmarks = np.array(pairs, dtype=float)
    points = np.array(targets, dtype=float).reshape(-1, 2)
    if len(landmarks) < 3:
        raise ValueError('degenerate')
    if not (inside(landmarks[:, 0], pre).all() and inside(landmarks[:, 1], board).all()
            and inside(points, pre).all()):
        raise ValueError('bounds')
    optical = affine(landmarks[:, 0], landmarks[:, 1])
    pixels = transform_points(optical, points) if len(points) else points
    return optical, points, pixels


class Template:
    def __init__(self, path: Path):
        raw = path.read_bytes()
        self.digest = hashlib.sha256(raw).hexdigest()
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
                raster: tuple[int, int] | None = None, enabled: list[bool] | None = None,
                *, grid_step: float | None = None, grid_area: tuple[float, float] | None = None) -> dict:
        if not inside(self.teach, board).all():
            raise ValueError('bounds')
        optical, points, pixels = project_pixels(pairs, targets, pre, board)
        stage = transform_points(self.stage, pixels) if len(points) else points
        active = np.ones(len(points), dtype=bool) if enabled is None else np.asarray(enabled, dtype=bool)
        result = dict(overlaps=[], invalidRegions=[], prePolygons=[], idealOffsets=None,
                      board=pixels.tolist(), stage=stage.tolist(), valid=inside(pixels, board).tolist(),
                      polygons=[], regionsValid=False, footprints=None)
        if diameter:
            # A circular physical footprint becomes an ellipse under an affine map.
            result['footprints'] = [(np.linalg.inv(m[:2, :2]) * (diameter / 2)).tolist()
                                    for m in (self.stage @ optical, self.stage)]
            if grid_step is not None:
                # Shared affine offsets keep the preview independent of the target count.
                offsets = np.array([(x, y) for y in (-1, 0, 1) for x in (-1, 0, 1)]) * grid_step
                samples = stage[:, None] + offsets
                result['overlaps'] = overlapping_spots(samples.reshape(-1, 2), np.repeat(active, 9), diameter, 9)
                result['sampleOffsets'] = {'stage': offsets.tolist()}
                result['coverageOffsets'] = {}
                half = grid_step + diameter / 2
                corners = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]]) * half
                valid = np.ones(len(points), dtype=bool)
                for role, centers, size_px, matrix in (('pre', points, pre, self.stage @ optical),
                                                       ('board', pixels, board, self.stage)):
                    inverse = np.linalg.inv(matrix[:2, :2])
                    delta = offsets @ inverse.T
                    result['sampleOffsets'][role] = delta.tolist()
                    result['coverageOffsets'][role] = (corners @ inverse.T).tolist()
                    # Exact axis-aligned extents of the transformed circular spots.
                    extent = np.abs(delta).max(axis=0) + np.linalg.norm(inverse, axis=1) * diameter / 2
                    valid &= inside(centers - extent, size_px) & inside(centers + extent, size_px)
                result['valid'] = valid.tolist()
            else:
                result['overlaps'] = overlapping_spots(stage, active, diameter)
        # Default to one raster interval per axis, in stage coordinates.
        size = (side, side) if side is not None else raster
        if grid_step is not None:
            size = grid_area or (3 * grid_step, 3 * grid_step)
        if size and active.any():
            offsets = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]]) * (np.asarray(size) / 2)
            # All targets share the same unrounded corner offsets under an affine map.
            board_offsets = offsets @ np.linalg.inv(self.stage[:2, :2]).T
            inverse_optical = np.linalg.inv(optical)
            pre_offsets = board_offsets @ inverse_optical[:2, :2].T
            result['idealOffsets'] = {'pre': pre_offsets.tolist(), 'board': board_offsets.tolist()}
            vertices_px = pixels[:, None] + board_offsets
            if grid_step is not None:
                # Remove affine fit noise at half pixels before rounding ties to even.
                vertices_px = np.round(vertices_px, decimals=9)
            polygons = np.rint(vertices_px)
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
            if grid_step is not None:
                # Compute in physical units, including rotation, shear and reflections.
                vertices = (polygons - pixels[:, None]) @ self.stage[:2, :2].T
                lengths = np.linalg.norm(edges @ self.stage[:2, :2].T, axis=2)
                # Quadrilateral area is half the absolute cross product of its diagonals.
                diagonals = vertices[:, 2:] - vertices[:, :2]
                area = np.abs(np.linalg.det(diagonals)) / 2
                # All nine centers are strictly inside iff the four outer centers are.
                sides = np.roll(vertices, -1, axis=1) - vertices
                margin = np.abs(sides[:, :, 0] * vertices[:, :, 1] - sides[:, :, 1] * vertices[:, :, 0])
                required = grid_step * np.abs(sides).sum(axis=2)
                clipped = (margin <= required + 1e-9).any(axis=1)
                estimated = area / grid_step**2
                result['clippedGrids'] = np.flatnonzero(active & valid & clipped).tolist()
                result['lowSpotGrids'] = np.flatnonzero(active & valid & (estimated < 8.5 - 1e-9)).tolist()
                result['regionStats'] = dict(
                    dimensions=((lengths[:, :2] + lengths[:, 2:]) / 2).tolist(),
                    centerShift=np.linalg.norm(vertices.mean(axis=1), axis=1).tolist(),
                    areaError=((area / (size[0] * size[1]) - 1) * 100).tolist(),
                    estimatedSpots=estimated.tolist(),
                )
            result['invalidRegions'] = np.flatnonzero(active & ~valid).tolist()
            result['regionsValid'] = not result['invalidRegions']
            micro = transform_points(inverse_optical, polygons.reshape(-1, 2))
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


def read_targets(path: Path, prefix: str) -> list:
    """Read a SpatialBridge export or a two-column CSV in native microscopy pixels."""
    targets = []
    with path.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream, strict=True)
        columns = reader.fieldnames or []
        if 'point_id' in columns:
            raise ValueError('Use target coordinates, not individual sampling points')
        x, y = ('pre_x_px', 'pre_y_px') if 'pre_x_px' in columns else ('x', 'y')
        if x not in columns or y not in columns:
            raise ValueError('CSV header must contain x,y or pre_x_px,pre_y_px')
        used = set()
        for row in reader:
            name = row.get('target') if 'target' in columns else f'{prefix}{len(targets) + 1}'
            if not name or not name.startswith(prefix) or not name[len(prefix):].isdecimal():
                raise ValueError(f'Invalid target on line {reader.line_num}')
            number = int(name[len(prefix):])
            if not 1 <= number <= 999999999 or number in used or len(targets) >= 10000:
                raise ValueError('Invalid or duplicate target ID or too many targets')
            used.add(number)
            targets.append([number, float(row[x]), float(row[y])])
    if not targets:
        raise ValueError('No targets in CSV')
    return targets


def main(config: dict) -> None:
    parser = argparse.ArgumentParser(description='Create a flexImaging .mis draft for this calibrated plate.')
    parser.add_argument('template', type=Path, help='Original, unchanged .mis or .bak template')
    parser.add_argument('output', type=Path, help='New .mis file (existing files are never overwritten)')
    parser.add_argument('--csv', type=Path, help='Replace embedded targets with x,y or pre_x_px,pre_y_px CSV')
    args = parser.parse_args()
    try:
        if args.output.suffix.lower() != '.mis':
            raise ValueError('Output must end in .mis')
        template = Template(args.template)
        if template.digest != config['digest']:
            raise ValueError('Template does not match the calibrated plate')
        rows = read_targets(args.csv, config['prefix']) if args.csv else config['targets']
        result = template.project(config['pairs'], [row[1:] for row in rows], config['pre'], config['board'],
                                  **config['settings'])
        result['ids'] = [row[0] for row in rows]
        if not all(result['valid']) or not result['regionsValid']:
            raise ValueError('Outside plate, duplicate, or invalid measurement areas')
        draft = template.draft(result, config['settings']['raster'], config['append'], config['prefix'])
        with args.output.open('xb') as stream:
            stream.write(draft)
        if config['settings']['grid_step'] is not None:
            print('Experimental grid: verify spot counts and centers in flexImaging before acquisition.')
        if result['overlaps']:
            print(f"Warning: {len(result['overlaps'])} targets with overlapping beam footprints")
        print(f'{len(rows)} new areas. Verify the method, raster and actual spots in flexImaging.')
    except (ValueError, TypeError, OSError, ET.ParseError, csv.Error, LookupError) as error:
        parser.error(str(error))


if __name__ == '__main__' and CONFIG is not None:
    main(CONFIG)
