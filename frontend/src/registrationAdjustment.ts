import type {GridPoint} from './types';

// Increasing the assumed SBD row moves its footprint opposite to the grid's
// row direction. Infer that direction from image coordinates, including rotations.
export function upwardRowOffsetSign(points: GridPoint[], axis: 'original_x' | 'original_y' | undefined): number | null {
  if (!axis) return null;
  const other = axis === 'original_x' ? 'original_y' : 'original_x';
  const anchors = new Map<string, {row: number; y: number}>();
  let covariance = 0;
  let variance = 0;
  for (const point of points) {
    const row = point[axis];
    const column = point[other];
    const y = point.pre_y ?? point.y;
    if (row == null || column == null || !Number.isFinite(row) || !Number.isFinite(column) || !Number.isFinite(y)) continue;
    const key = `${point.raster}:${column}`;
    const anchor = anchors.get(key);
    if (!anchor) {
      anchors.set(key, {row, y});
      continue;
    }
    const delta = row - anchor.row;
    covariance += delta * (y - anchor.y);
    variance += delta * delta;
  }
  if (!variance || Math.abs(covariance / variance) < 1e-6) return null;
  return Math.sign(covariance);
}
