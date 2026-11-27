import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIonHeatmapColors,
  buildIntensityHeatmapColors,
  colormapGradientCss,
  computePercentile,
  formatIntensity,
  sampleColormap,
  type IonExtractionResult,
} from '../src/ionHeatmap.ts';

const sampleData: IonExtractionResult = {
  spot_ids: [10, 11, 12, 13, 14, 99],
  coordinates: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [0, 1]],
  rasters: [0, 0, 0, 0, 0, 1],
  channels: [
    {
      mz: 726.5025,
      tolerance: 5,
      unit: 'ppm',
      mz_min: 726.4988,
      mz_max: 726.5061,
      bin_count: 2,
      intensities: [0, 10, 20, 30, 1000, 5000],
    },
    {
      mz: 704.5209,
      tolerance: 5,
      unit: 'ppm',
      mz_min: 704.517,
      mz_max: 704.524,
      bin_count: 1,
      intensities: [5, 5, 5, 5, 5, 5],
    },
  ],
  normalization: null,
  aggregation: 'sum',
};

test('sampleColormap clamps out-of-range inputs and returns valid RGB endpoints', () => {
  assert.deepEqual(sampleColormap('grayscale', -1), [16, 16, 16]);
  assert.deepEqual(sampleColormap('grayscale', 2), [250, 250, 250]);
  assert.deepEqual(sampleColormap('grayscale', 0.5), [128, 128, 128]);
  assert.ok(colormapGradientCss('viridis').startsWith('linear-gradient(to right,'));
});

test('buildIonHeatmapColors filters by primaryRaster and respects p99 vs linear vs log scaling', () => {
  const linear = buildIonHeatmapColors(
    sampleData,
    {channelIndex: 0, colormap: 'grayscale', scaleMode: 'linear', hideZeros: false},
    0,
  );
  assert.equal(linear.stats.totalCount, 5);
  assert.equal(linear.stats.nonZeroCount, 4);
  assert.equal(linear.stats.max, 1000);
  assert.equal(linear.colors.has(99), false);
  assert.equal(linear.colors.get(10), 'rgb(16, 16, 16)');
  assert.equal(linear.colors.get(14), 'rgb(250, 250, 250)');
  assert.equal(linear.values.get(13), 30);

  const log = buildIonHeatmapColors(
    sampleData,
    {channelIndex: 0, colormap: 'grayscale', scaleMode: 'log', hideZeros: false},
    0,
  );
  assert.notEqual(log.colors.get(12), linear.colors.get(12));

  const p99 = buildIonHeatmapColors(
    sampleData,
    {channelIndex: 0, colormap: 'viridis', scaleMode: 'p99', hideZeros: false},
    0,
  );
  assert.ok(p99.stats.vmax < 1000);
  assert.equal(computePercentile([10, 20, 30, 1000], 0.99), p99.stats.p99);
});

test('buildIonHeatmapColors hideZeros omits zero-intensity spots from colors while keeping values', () => {
  const hidden = buildIonHeatmapColors(
    sampleData,
    {channelIndex: 0, colormap: 'viridis', scaleMode: 'linear', hideZeros: true},
    0,
  );
  assert.equal(hidden.colors.has(10), false);
  assert.equal(hidden.values.get(10), 0);
  assert.equal(hidden.colors.size, 4);
});

test('manual field intensities update point colors and restore exactly', () => {
  const data = {spot_ids: [10, 11, 12], rasters: [0, 0, 0], intensities: [10, 50, 100]};
  const config = {colormap: 'grayscale' as const, scaleMode: 'linear' as const, hideZeros: false};
  const original = buildIntensityHeatmapColors(data, config, 0);
  const edited = buildIntensityHeatmapColors({...data, intensities: [80, 50, 100]}, config, 0);
  assert.equal(edited.values.get(10), 80);
  assert.notEqual(edited.colors.get(10), original.colors.get(10));
  assert.equal(edited.colors.get(11), original.colors.get(11));
  const zero = buildIntensityHeatmapColors({...data, intensities: [0, 50, 100]}, {...config, hideZeros: true}, 0);
  assert.equal(zero.values.get(10), 0);
  assert.equal(zero.colors.has(10), false);
  assert.deepEqual(buildIntensityHeatmapColors(data, config, 0), original);
  assert.deepEqual(data.intensities, [10, 50, 100]);
});

test('buildIonHeatmapColors handles all-zero channels and channel switching safely', () => {
  const zeroData: IonExtractionResult = {
    ...sampleData,
    channels: [{...sampleData.channels[0], intensities: [0, 0, 0, 0, 0, 0]}],
  };
  const res = buildIonHeatmapColors(
    zeroData,
    {channelIndex: 0, colormap: 'viridis', scaleMode: 'p99', hideZeros: false},
    0,
  );
  assert.equal(res.stats.vmax, 0);
  assert.equal(res.colors.get(10), 'rgb(68, 1, 84)');

  const ch1 = buildIonHeatmapColors(
    sampleData,
    {channelIndex: 1, colormap: 'hot', scaleMode: 'linear', hideZeros: false},
    0,
  );
  assert.equal(ch1.stats.max, 5);
  assert.equal(formatIntensity(36762), '36.8k');
  assert.equal(formatIntensity(0), '0');
});
