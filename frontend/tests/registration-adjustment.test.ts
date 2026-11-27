import {describe, expect, test} from 'bun:test';
import {upwardRowOffsetSign} from '../src/registrationAdjustment';
import type {GridPoint} from '../src/types';

function point(row: number, y: number, raster = 0): GridPoint {
  return {spot_id: row, raster, original_x: row, original_y: 2, x: 0, y, pre_y: y, detected: false};
}

describe('image direction for row adjustments', () => {
  test('handles the rotated acquisition with decreasing image y', () => {
    expect(upwardRowOffsetSign([point(10, 300), point(12, 180)], 'original_x')).toBe(-1);
  });
  test('handles increasing image y and unsorted rows', () => {
    expect(upwardRowOffsetSign([point(12, 300), point(10, 180)], 'original_x')).toBe(1);
  });
  test('does not mix coordinates from different rasters', () => {
    expect(upwardRowOffsetSign([point(0, 100), point(1, 110), point(10, -500, 1), point(11, -490, 1)], 'original_x')).toBe(1);
  });
  test('supports the other original axis', () => {
    const points = [point(10, 300), point(12, 180)].map((p) => ({...p, original_y: p.original_x, original_x: 2}));
    expect(upwardRowOffsetSign(points, 'original_y')).toBe(-1);
  });
  test('waits for usable vertical grid coordinates', () => {
    expect(upwardRowOffsetSign([], 'original_x')).toBeNull();
    expect(upwardRowOffsetSign([point(1, 100), point(2, 100)], 'original_x')).toBeNull();
    expect(upwardRowOffsetSign([point(1, 100)], undefined)).toBeNull();
  });
});
