import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countBinsInRange,
  detectTopPeaks,
  downsampleSpectrum,
  rangeToIonTarget,
  snapPeakInWindow,
} from '../src/spectrumUtils.ts';

test('downsampleSpectrum preserves sharp peaks in dense spectra', () => {
  const n = 2000;
  const mz = Array.from({length: n}, (_, i) => 300 + i * 0.5);
  const intensities = Array.from({length: n}, () => 5);
  intensities[401] = 12345; // m/z 500.5
  intensities[1603] = 8888; // m/z 1101.5

  const sampled = downsampleSpectrum(mz, intensities, 300, 1300, 100);
  assert.ok(sampled.length <= 105);
  assert.ok(sampled.some((p) => Math.abs(p.mz - 500.5) < 1e-9 && p.intensity === 12345));
  assert.ok(sampled.some((p) => Math.abs(p.mz - 1101.5) < 1e-9 && p.intensity === 8888));
});

test('detectTopPeaks respects separation distance and descending intensity order', () => {
  const mz = [500.0, 500.1, 500.2, 500.3, 501.0, 501.1, 501.2, 726.5, 726.52, 726.55];
  const intensities = [10, 800, 750, 20, 15, 600, 12, 30, 1500, 40];
  const peaks = detectTopPeaks(mz, intensities, 5, 0.5);
  assert.equal(peaks.length, 3);
  assert.equal(peaks[0].mz, 726.52);
  assert.equal(peaks[1].mz, 500.1);
  assert.equal(peaks[2].mz, 501.1);
});

test('snapPeakInWindow selects highest peak within cursor window', () => {
  const mz = [726.48, 726.49, 726.50, 726.51, 726.52];
  const intensities = [20, 110, 950, 300, 40];
  const snapped = snapPeakInWindow(mz, intensities, 726.508, 0.015);
  assert.ok(snapped);
  assert.equal(snapped.mz, 726.50);
  assert.equal(snapped.intensity, 950);
});

test('rangeToIonTarget converts arbitrary min/max to center +/- Da and counts bins', () => {
  const mz = [726.48, 726.49, 726.50, 726.51, 726.52];
  const target = rangeToIonTarget(726.51, 726.49, mz);
  assert.equal(target.mz, 726.5);
  assert.equal(target.tolerance, 0.01);
  assert.equal(target.unit, 'Da');
  assert.equal(target.binCount, 3);
  assert.equal(countBinsInRange(mz, 726.49, 726.51), 3);
});
