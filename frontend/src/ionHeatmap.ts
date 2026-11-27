import type {HeatmapColors} from './types';

export type IonChannel = {
  mz: number;
  tolerance: number;
  unit: 'ppm' | 'Da';
  mz_min: number;
  mz_max: number;
  bin_count: number;
  intensities: number[];
  manual_originals?: Record<string, number>;
};

export type IonExtractionResult = {
  spot_ids: number[];
  coordinates: number[][];
  rasters: number[];
  channels: IonChannel[];
  normalization: string | null;
  aggregation: 'sum' | 'max';
  region?: string | null;
};

export type ColormapId = 'viridis' | 'inferno' | 'plasma' | 'cividis' | 'hot' | 'grayscale';
export type ScaleMode = 'p99' | 'linear' | 'log';

export type IonHeatmapConfig = {
  channelIndex: number;
  colormap: ColormapId;
  scaleMode: ScaleMode;
  hideZeros: boolean;
};

export type IonHeatmapStats = {
  min: number;
  max: number;
  p99: number;
  vmax: number;
  nonZeroCount: number;
  totalCount: number;
};

export type IonHeatmapBuildResult = {
  colors: HeatmapColors;
  values: Map<number, number>;
  stats: IonHeatmapStats;
};

type RgbStop = [number, number, number];

const COLORMAP_STOPS: Record<ColormapId, RgbStop[]> = {
  viridis: [
    [68, 1, 84],
    [72, 40, 120],
    [62, 74, 137],
    [49, 104, 142],
    [38, 130, 142],
    [31, 158, 137],
    [53, 183, 121],
    [109, 205, 89],
    [180, 222, 44],
    [253, 231, 37],
  ],
  inferno: [
    [0, 0, 4],
    [27, 12, 65],
    [74, 12, 107],
    [120, 28, 109],
    [165, 44, 96],
    [207, 68, 70],
    [237, 105, 37],
    [251, 155, 6],
    [247, 209, 61],
    [252, 255, 164],
  ],
  plasma: [
    [13, 8, 135],
    [75, 3, 161],
    [125, 3, 168],
    [168, 34, 150],
    [203, 70, 121],
    [229, 107, 93],
    [248, 148, 65],
    [253, 195, 40],
    [240, 249, 33],
  ],
  cividis: [
    [0, 32, 76],
    [28, 53, 108],
    [65, 77, 107],
    [98, 100, 111],
    [129, 125, 117],
    [161, 152, 116],
    [195, 180, 105],
    [229, 209, 82],
    [253, 231, 56],
  ],
  hot: [
    [10, 0, 0],
    [95, 0, 0],
    [185, 10, 0],
    [245, 70, 0],
    [255, 155, 0],
    [255, 225, 65],
    [255, 255, 235],
  ],
  grayscale: [
    [16, 16, 16],
    [128, 128, 128],
    [250, 250, 250],
  ],
};

export const COLORMAP_IDS: ColormapId[] = ['viridis', 'inferno', 'plasma', 'cividis', 'hot', 'grayscale'];

export function sampleColormap(colormap: ColormapId, t: number): RgbStop {
  const stops = COLORMAP_STOPS[colormap] ?? COLORMAP_STOPS.viridis;
  const clamped = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  if (clamped <= 0) return stops[0];
  if (clamped >= 1) return stops[stops.length - 1];
  const scaled = clamped * (stops.length - 1);
  const index = Math.floor(scaled);
  const frac = scaled - index;
  const a = stops[index];
  const b = stops[Math.min(stops.length - 1, index + 1)];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

export function colormapGradientCss(colormap: ColormapId): string {
  const stops = COLORMAP_STOPS[colormap] ?? COLORMAP_STOPS.viridis;
  const parts = stops.map(([r, g, b], index) => {
    const pct = Math.round((index / (stops.length - 1)) * 100);
    return `rgb(${r}, ${g}, ${b}) ${pct}%`;
  });
  return `linear-gradient(to right, ${parts.join(', ')})`;
}

export function computePercentile(sortedValues: number[], percentile: number): number {
  if (!sortedValues.length) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const clamped = Math.min(1, Math.max(0, percentile));
  const pos = (sortedValues.length - 1) * clamped;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sortedValues[lower];
  return sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * (pos - lower);
}

export function buildIonHeatmapColors(
  data: IonExtractionResult,
  config: IonHeatmapConfig,
  primaryRaster?: number | null,
): IonHeatmapBuildResult {
  const channel = data.channels[config.channelIndex] ?? data.channels[0];
  return buildIntensityHeatmapColors({
    spot_ids: data.spot_ids,
    rasters: data.rasters,
    intensities: channel?.intensities ?? [],
  }, config, primaryRaster);
}

export function buildIntensityHeatmapColors(
  data: {spot_ids: number[]; rasters: number[]; intensities: number[]},
  config: Omit<IonHeatmapConfig, 'channelIndex'>,
  primaryRaster?: number | null,
): IonHeatmapBuildResult {
  const colors: HeatmapColors = new Map();
  const values = new Map<number, number>();
  if (!data.spot_ids.length) {
    return {colors, values, stats: {min: 0, max: 0, p99: 0, vmax: 0, nonZeroCount: 0, totalCount: 0}};
  }

  const intensities = data.intensities;
  const rasters = data.rasters;
  const filterRaster = primaryRaster != null && Number.isFinite(primaryRaster) && rasters.length === data.spot_ids.length;

  const nonZero: number[] = [];
  let min = Infinity;
  let max = 0;
  let totalCount = 0;

  for (let i = 0; i < data.spot_ids.length; i += 1) {
    if (filterRaster && rasters[i] !== primaryRaster) continue;
    const spotId = data.spot_ids[i];
    const raw = intensities[i];
    if (!Number.isFinite(spotId) || !Number.isFinite(raw)) continue;
    const val = Math.max(0, raw);
    values.set(spotId, val);
    totalCount += 1;
    if (val < min) min = val;
    if (val > max) max = val;
    if (val > 0) nonZero.push(val);
  }

  if (!totalCount) {
    return {colors, values, stats: {min: 0, max: 0, p99: 0, vmax: 0, nonZeroCount: 0, totalCount: 0}};
  }
  if (!Number.isFinite(min)) min = 0;

  nonZero.sort((a, b) => a - b);
  const p99 = nonZero.length ? computePercentile(nonZero, 0.99) : max;
  const vmax = config.scaleMode === 'p99' ? (p99 > 0 ? p99 : max) : max;
  const logDenom = vmax > 0 ? Math.log1p(vmax) : 0;

  for (const [spotId, val] of values.entries()) {
    if (config.hideZeros && val <= 0) continue;
    let t = 0;
    if (vmax > 0 && val > 0) {
      if (config.scaleMode === 'log') {
        t = logDenom > 0 ? Math.min(1, Math.log1p(val) / logDenom) : 0;
      } else {
        t = Math.min(1, val / vmax);
      }
    }
    const [r, g, b] = sampleColormap(config.colormap, t);
    colors.set(spotId, `rgb(${r}, ${g}, ${b})`);
  }

  return {
    colors,
    values,
    stats: {
      min,
      max,
      p99,
      vmax,
      nonZeroCount: nonZero.length,
      totalCount,
    },
  };
}

export function formatIntensity(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 1) return value.toFixed(2);
  if (abs >= 0.001) return value.toFixed(4);
  return value.toExponential(2);
}
