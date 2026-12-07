import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countBinsInRange,
  detectTopPeaks,
  downsampleSpectrum,
  formatPeakIntensity,
  rangeToIonTarget,
  snapPeakInWindow,
} from '../src/spectrumUtils.ts';
import {resolveSpotHeroMetric} from '../src/utils.ts';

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

test('formatPeakIntensity formats exact intensities without k/M abbreviation', () => {
  assert.equal(formatPeakIntensity(16821), '16,821');
  assert.equal(formatPeakIntensity(0), '0');
  assert.equal(formatPeakIntensity(22.53812), '22.5381');
  assert.equal(formatPeakIntensity(Number.NaN), '—');
});

test('resolveSpotHeroMetric prefers matching active ion channel over spot normalization', () => {
  const spot = {
    spot_id: 4064,
    raster: 0,
    value: 22.538,
    field_key: 'rms',
    field_label: 'Root Mean Square',
    normalizations: [{key: 'rms', label: 'Root Mean Square', value: 22.538}],
  };

  assert.deepEqual(
    resolveSpotHeroMetric({spot, selectedFieldKey: 'rms'}),
    {value: 22.538, label: 'Root Mean Square'},
  );

  const ionValues = new Map([[4064, 16821]]);
  assert.deepEqual(
    resolveSpotHeroMetric({
      spot,
      selectedFieldKey: 'rms',
      ionChannel: {mz: 542.83, tolerance: 0.1, unit: 'Da'},
      ionValues,
      primaryRaster: 0,
    }),
    {value: 16821, label: 'm/z 542.8300 (±0.1 Da)'},
  );

  assert.deepEqual(
    resolveSpotHeroMetric({
      spot: {...spot, raster: 1},
      selectedFieldKey: 'rms',
      ionChannel: {mz: 542.83, tolerance: 0.1, unit: 'Da'},
      ionValues,
      primaryRaster: 0,
    }),
    {value: 22.538, label: 'Root Mean Square'},
  );
});
