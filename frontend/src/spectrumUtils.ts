export type SpectrumPoint = {
  mz: number;
  intensity: number;
  index: number;
};

export type DetectedPeak = {
  mz: number;
  intensity: number;
  index: number;
};

export type IonRangeTarget = {
  mz: number;
  tolerance: number;
  unit: 'Da';
  mzMin: number;
  mzMax: number;
  binCount: number;
};

export function lowerBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function upperBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function countBinsInRange(mz: readonly number[], minMz: number, maxMz: number): number {
  if (!mz.length || !Number.isFinite(minMz) || !Number.isFinite(maxMz) || maxMz < minMz) return 0;
  const start = lowerBound(mz, minMz);
  const end = upperBound(mz, maxMz);
  return Math.max(0, end - start);
}

/**
 * Downsample a dense sorted spectrum into pixel buckets while preserving
 * the strongest peak in every bucket so narrow MALDI peaks never vanish.
 */
export function downsampleSpectrum(
  mz: readonly number[],
  intensities: readonly number[],
  minMz: number,
  maxMz: number,
  pixelBuckets = 900,
): SpectrumPoint[] {
  const len = Math.min(mz.length, intensities.length);
  if (len === 0 || maxMz <= minMz) return [];
  const start = Math.max(0, lowerBound(mz, minMz) - 1);
  const end = Math.min(len, upperBound(mz, maxMz) + 1);
  const visibleCount = end - start;
  if (visibleCount <= 0) return [];

  const buckets = Math.max(60, Math.floor(pixelBuckets));
  if (visibleCount <= buckets * 2) {
    const raw: SpectrumPoint[] = [];
    for (let i = start; i < end; i += 1) {
      raw.push({mz: mz[i], intensity: intensities[i], index: i});
    }
    return raw;
  }

  const span = maxMz - minMz;
  const out: SpectrumPoint[] = [];
  let currentBucket = -1;
  let bestMz = 0;
  let bestVal = -Infinity;
  let bestIdx = -1;

  for (let i = start; i < end; i += 1) {
    const x = mz[i];
    const y = intensities[i];
    const b = Math.min(buckets - 1, Math.max(0, Math.floor(((x - minMz) / span) * buckets)));
    if (b !== currentBucket) {
      if (bestIdx >= 0) out.push({mz: bestMz, intensity: bestVal, index: bestIdx});
      currentBucket = b;
      bestMz = x;
      bestVal = y;
      bestIdx = i;
    } else if (y > bestVal) {
      bestMz = x;
      bestVal = y;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0) out.push({mz: bestMz, intensity: bestVal, index: bestIdx});
  return out;
}

/**
 * Detect top prominent local-maxima peaks in a spectrum, enforcing minimum m/z spacing.
 */
export function detectTopPeaks(
  mz: readonly number[],
  intensities: readonly number[],
  maxPeaks = 12,
  minSeparationDa = 0.6,
  range?: {minMz: number; maxMz: number},
): DetectedPeak[] {
  const len = Math.min(mz.length, intensities.length);
  if (len === 0 || maxPeaks <= 0) return [];
  const start = range ? lowerBound(mz, range.minMz) : 0;
  const end = range ? upperBound(mz, range.maxMz) : len;
  if (end - start <= 0) return [];

  const candidates: DetectedPeak[] = [];
  for (let i = start; i < end; i += 1) {
    const val = intensities[i];
    if (!Number.isFinite(val) || val <= 0) continue;
    const prev = i > 0 ? intensities[i - 1] : 0;
    const next = i + 1 < len ? intensities[i + 1] : 0;
    if (val >= prev && val >= next && (val > prev || val > next || end - start === 1)) {
      candidates.push({mz: mz[i], intensity: val, index: i});
    }
  }
  candidates.sort((a, b) => b.intensity - a.intensity);

  const picked: DetectedPeak[] = [];
  for (const cand of candidates) {
    if (picked.every((item) => Math.abs(item.mz - cand.mz) >= minSeparationDa)) {
      picked.push(cand);
      if (picked.length >= maxPeaks) break;
    }
  }
  return picked;
}

/**
 * Snap a cursor m/z position to the highest point within +/- halfWindowMz.
 */
export function snapPeakInWindow(
  mz: readonly number[],
  intensities: readonly number[],
  cursorMz: number,
  halfWindowMz: number,
): DetectedPeak | null {
  const len = Math.min(mz.length, intensities.length);
  if (len === 0 || !Number.isFinite(cursorMz)) return null;
  const lo = lowerBound(mz, cursorMz - Math.max(0, halfWindowMz));
  const hi = upperBound(mz, cursorMz + Math.max(0, halfWindowMz));
  if (hi <= lo) {
    const nearest = Math.min(len - 1, Math.max(0, lo));
    return {mz: mz[nearest], intensity: intensities[nearest], index: nearest};
  }
  let bestIdx = lo;
  let bestVal = intensities[lo];
  for (let i = lo + 1; i < hi; i += 1) {
    if (intensities[i] > bestVal) {
      bestVal = intensities[i];
      bestIdx = i;
    }
  }
  return {mz: mz[bestIdx], intensity: bestVal, index: bestIdx};
}

export function rangeToIonTarget(
  rawMin: number,
  rawMax: number,
  axisMz?: readonly number[],
): IonRangeTarget {
  const mzMin = Math.min(rawMin, rawMax);
  const mzMax = Math.max(rawMin, rawMax);
  const center = (mzMin + mzMax) / 2;
  const halfWidth = Math.max(1e-6, (mzMax - mzMin) / 2);
  const binCount = axisMz ? countBinsInRange(axisMz, mzMin, mzMax) : 0;
  return {
    mz: Number(center.toFixed(6)),
    tolerance: Number(halfWidth.toFixed(6)),
    unit: 'Da',
    mzMin,
    mzMax,
    binCount,
  };
}

export function formatMz(value: number, decimals = 4): string {
  if (!Number.isFinite(value)) return '—';
  return value.toFixed(decimals);
}

/** Format an exact single-peak intensity for inspection without abbreviating thousands. */
export function formatPeakIntensity(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  if (Math.abs(value) >= 1e-3) {
    return value.toLocaleString(undefined, {maximumFractionDigits: 4});
  }
  return value.toExponential(2);
}
