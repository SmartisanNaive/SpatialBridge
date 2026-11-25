import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {formatIntensity} from '../ionHeatmap';
import {
  countBinsInRange,
  detectTopPeaks,
  downsampleSpectrum,
  formatMz,
  snapPeakInWindow,
  type DetectedPeak,
} from '../spectrumUtils';
import {useI18n} from '../i18n';
import './SpectrumPlot.css';

export type SpectrumInteractionMode = 'peak' | 'range' | 'pan';

export type SpectrumWindowHighlight = {
  mzMin: number;
  mzMax: number;
  label?: string;
  active?: boolean;
};

export interface SpectrumPlotProps {
  mz: number[];
  intensities: number[];
  mode?: 'profile' | 'centroid';
  height?: number;
  interactionMode?: SpectrumInteractionMode;
  activeWindows?: SpectrumWindowHighlight[];
  maxWindowBins?: number;
  viewRange?: {min: number; max: number} | null;
  onViewRangeChange?: (range: {min: number; max: number}) => void;
  onSelectPeak?: (mz: number, intensity: number) => void;
  onSelectRange?: (mzMin: number, mzMax: number, binCount: number) => void;
  showTopPeakLabels?: boolean;
  maxTopPeakLabels?: number;
}

const PAD = {top: 22, right: 16, bottom: 26, left: 52};

function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [];
  const rawStep = span / Math.max(2, count);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step = norm < 1.5 ? mag : norm < 3.5 ? 2 * mag : norm < 7.5 ? 5 * mag : 10 * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(6)));
    if (ticks.length > 20) break;
  }
  return ticks;
}

export function SpectrumPlot({
  mz,
  intensities,
  mode = 'profile',
  height = 190,
  interactionMode = 'peak',
  activeWindows = [],
  maxWindowBins = 4096,
  viewRange: controlledRange,
  onViewRangeChange,
  onSelectPeak,
  onSelectRange,
  showTopPeakLabels = true,
  maxTopPeakLabels = 8,
}: SpectrumPlotProps) {
  const {language} = useI18n();
  const text = (zh: string, en: string) => (language === 'zh' ? zh : en);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({width: 640, height});

  const fullMin = mz.length ? mz[0] : 0;
  const fullMax = mz.length ? mz[mz.length - 1] : 1;
  const [internalRange, setInternalRange] = useState<{min: number; max: number}>({
    min: fullMin,
    max: fullMax > fullMin ? fullMax : fullMin + 1,
  });

  useEffect(() => {
    const next = {min: fullMin, max: fullMax > fullMin ? fullMax : fullMin + 1};
    setInternalRange(next);
  }, [fullMin, fullMax]);

  const activeRange = controlledRange ?? internalRange;
  const setRange = useCallback(
    (next: {min: number; max: number}) => {
      const clampedMin = Math.max(fullMin, next.min);
      const clampedMax = Math.min(Math.max(fullMax, fullMin + 1e-3), next.max);
      const safe = clampedMax - clampedMin < 1e-3
        ? {min: clampedMin, max: Math.min(fullMax, clampedMin + 1e-3)}
        : {min: clampedMin, max: clampedMax};
      if (!controlledRange) setInternalRange(safe);
      onViewRangeChange?.(safe);
    },
    [controlledRange, fullMax, fullMin, onViewRangeChange],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setSize({width: Math.floor(rect.width), height});
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);

  const plotWidth = Math.max(40, size.width - PAD.left - PAD.right);
  const plotHeight = Math.max(40, size.height - PAD.top - PAD.bottom);

  const visibleSamples = useMemo(
    () => downsampleSpectrum(mz, intensities, activeRange.min, activeRange.max, Math.max(360, plotWidth * 1.6)),
    [mz, intensities, activeRange.min, activeRange.max, plotWidth],
  );

  const yMax = useMemo(() => {
    let peak = 0;
    for (let i = 0; i < visibleSamples.length; i += 1) {
      if (visibleSamples[i].intensity > peak) peak = visibleSamples[i].intensity;
    }
    return peak > 0 ? peak * 1.12 : 1;
  }, [visibleSamples]);

  const visiblePeaks = useMemo(() => {
    if (!showTopPeakLabels || !mz.length) return [];
    const sep = Math.max(0.08, (activeRange.max - activeRange.min) / 22);
    return detectTopPeaks(mz, intensities, maxTopPeakLabels, sep, {
      minMz: activeRange.min,
      maxMz: activeRange.max,
    });
  }, [showTopPeakLabels, mz, intensities, activeRange.min, activeRange.max, maxTopPeakLabels]);

  const mzToX = useCallback(
    (value: number) => PAD.left + ((value - activeRange.min) / Math.max(1e-9, activeRange.max - activeRange.min)) * plotWidth,
    [activeRange.min, activeRange.max, plotWidth],
  );

  const xToMz = useCallback(
    (px: number) => activeRange.min + ((px - PAD.left) / Math.max(1, plotWidth)) * (activeRange.max - activeRange.min),
    [activeRange.min, activeRange.max, plotWidth],
  );

  const valToY = useCallback(
    (val: number) => PAD.top + plotHeight - (Math.max(0, val) / yMax) * plotHeight,
    [plotHeight, yMax],
  );

  const [hoverPeak, setHoverPeak] = useState<DetectedPeak | null>(null);
  const [hoverCursor, setHoverCursor] = useState<{x: number; mz: number} | null>(null);
  const [brush, setBrush] = useState<{startMz: number; currentMz: number} | null>(null);
  const dragRef = useRef<{
    kind: 'brush' | 'pan';
    pointerId: number;
    startX: number;
    startMz: number;
    startRange: {min: number; max: number};
    moved: boolean;
  } | null>(null);

  // Render spectrum curve/sticks onto crisp HiDPI Canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(size.width * dpr));
    canvas.height = Math.max(1, Math.floor(size.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);

    // Subtle scientific grid
    ctx.strokeStyle = 'rgba(130, 175, 158, 0.10)';
    ctx.lineWidth = 1;
    const yTicks = niceTicks(0, yMax, 4);
    for (const tick of yTicks) {
      const y = Math.round(valToY(tick)) + 0.5;
      if (y < PAD.top || y > PAD.top + plotHeight) continue;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(PAD.left + plotWidth, y);
      ctx.stroke();
    }
    const xTicks = niceTicks(activeRange.min, activeRange.max, 6);
    for (const tick of xTicks) {
      const x = Math.round(mzToX(tick)) + 0.5;
      if (x < PAD.left || x > PAD.left + plotWidth) continue;
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, PAD.top + plotHeight);
      ctx.stroke();
    }

    // Active heatmap m/z windows
    for (const win of activeWindows) {
      const x1 = Math.max(PAD.left, Math.min(PAD.left + plotWidth, mzToX(win.mzMin)));
      const x2 = Math.max(PAD.left, Math.min(PAD.left + plotWidth, mzToX(win.mzMax)));
      if (x2 < PAD.left || x1 > PAD.left + plotWidth) continue;
      const w = Math.max(2, x2 - x1);
      ctx.fillStyle = win.active ? 'rgba(245, 158, 11, 0.22)' : 'rgba(52, 211, 153, 0.14)';
      ctx.fillRect(x1, PAD.top, w, plotHeight);
      ctx.strokeStyle = win.active ? 'rgba(251, 191, 36, 0.85)' : 'rgba(52, 211, 153, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, PAD.top);
      ctx.lineTo(x1, PAD.top + plotHeight);
      ctx.moveTo(x1 + w, PAD.top);
      ctx.lineTo(x1 + w, PAD.top + plotHeight);
      ctx.stroke();
    }

    // Clip trace to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotWidth, plotHeight);
    ctx.clip();

    if (visibleSamples.length) {
      const baselineY = PAD.top + plotHeight;
      if (mode === 'centroid' || visibleSamples.length <= plotWidth * 0.45) {
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = mode === 'centroid' ? 1.5 : 1.25;
        ctx.beginPath();
        for (let i = 0; i < visibleSamples.length; i += 1) {
          const p = visibleSamples[i];
          const x = mzToX(p.mz);
          const y = valToY(p.intensity);
          ctx.moveTo(x, baselineY);
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        const grad = ctx.createLinearGradient(0, PAD.top, 0, baselineY);
        grad.addColorStop(0, 'rgba(52, 211, 153, 0.34)');
        grad.addColorStop(1, 'rgba(52, 211, 153, 0.02)');

        ctx.beginPath();
        ctx.moveTo(mzToX(visibleSamples[0].mz), baselineY);
        for (let i = 0; i < visibleSamples.length; i += 1) {
          ctx.lineTo(mzToX(visibleSamples[i].mz), valToY(visibleSamples[i].intensity));
        }
        ctx.lineTo(mzToX(visibleSamples[visibleSamples.length - 1].mz), baselineY);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < visibleSamples.length; i += 1) {
          const x = mzToX(visibleSamples[i].mz);
          const y = valToY(visibleSamples[i].intensity);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#4ade80';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    ctx.restore();

    // Axes
    ctx.strokeStyle = 'rgba(180, 210, 198, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, PAD.top);
    ctx.lineTo(PAD.left, PAD.top + plotHeight);
    ctx.lineTo(PAD.left + plotWidth, PAD.top + plotHeight);
    ctx.stroke();
  }, [size, activeRange, yMax, visibleSamples, activeWindows, mode, plotWidth, plotHeight, mzToX, valToY]);

  const xTicks = useMemo(() => niceTicks(activeRange.min, activeRange.max, 6), [activeRange.min, activeRange.max]);
  const yTicks = useMemo(() => niceTicks(0, yMax, 4), [yMax]);

  const brushInfo = useMemo(() => {
    if (!brush) return null;
    const min = Math.min(brush.startMz, brush.currentMz);
    const max = Math.max(brush.startMz, brush.currentMz);
    const bins = countBinsInRange(mz, min, max);
    return {min, max, bins, overLimit: mode === 'profile' && bins > maxWindowBins};
  }, [brush, mz, mode, maxWindowBins]);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!mz.length) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const ratio = Math.min(1, Math.max(0, (px - PAD.left) / Math.max(1, plotWidth)));
    const anchor = activeRange.min + ratio * (activeRange.max - activeRange.min);
    const factor = event.deltaY < 0 ? 0.72 : 1.38;
    const currentSpan = activeRange.max - activeRange.min;
    const fullSpan = Math.max(1e-3, fullMax - fullMin);
    const nextSpan = Math.min(fullSpan, Math.max(0.05, currentSpan * factor));
    const nextMin = anchor - ratio * nextSpan;
    const nextMax = nextMin + nextSpan;
    setRange({
      min: Math.max(fullMin, nextMin),
      max: Math.min(fullMax, Math.max(fullMin + nextSpan, nextMax)),
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !mz.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const clampedPx = Math.min(PAD.left + plotWidth, Math.max(PAD.left, px));
    const cursorMz = xToMz(clampedPx);
    const isBrush = interactionMode === 'range' || event.shiftKey;

    event.currentTarget.setPointerCapture(event.pointerId);
    if (isBrush) {
      dragRef.current = {
        kind: 'brush',
        pointerId: event.pointerId,
        startX: clampedPx,
        startMz: cursorMz,
        startRange: activeRange,
        moved: false,
      };
      setBrush({startMz: cursorMz, currentMz: cursorMz});
    } else if (interactionMode === 'pan') {
      dragRef.current = {
        kind: 'pan',
        pointerId: event.pointerId,
        startX: clampedPx,
        startMz: cursorMz,
        startRange: activeRange,
        moved: false,
      };
    } else {
      dragRef.current = {
        kind: 'pan',
        pointerId: event.pointerId,
        startX: clampedPx,
        startMz: cursorMz,
        startRange: activeRange,
        moved: false,
      };
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!mz.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const clampedPx = Math.min(PAD.left + plotWidth, Math.max(PAD.left, px));
    const cursorMz = xToMz(clampedPx);
    setHoverCursor({x: clampedPx, mz: cursorMz});

    const halfWin = ((activeRange.max - activeRange.min) / Math.max(1, plotWidth)) * 12;
    setHoverPeak(snapPeakInWindow(mz, intensities, cursorMz, halfWin));

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (Math.abs(clampedPx - drag.startX) > 4) drag.moved = true;

    if (drag.kind === 'brush') {
      setBrush({startMz: drag.startMz, currentMz: cursorMz});
    } else if (drag.moved) {
      const span = drag.startRange.max - drag.startRange.min;
      const deltaMz = ((drag.startX - clampedPx) / Math.max(1, plotWidth)) * span;
      let nextMin = drag.startRange.min + deltaMz;
      let nextMax = drag.startRange.max + deltaMz;
      if (nextMin < fullMin) {
        nextMin = fullMin;
        nextMax = fullMin + span;
      }
      if (nextMax > fullMax) {
        nextMax = fullMax;
        nextMin = Math.max(fullMin, fullMax - span);
      }
      setRange({min: nextMin, max: nextMax});
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {}

    if (drag.kind === 'brush') {
      const rect = event.currentTarget.getBoundingClientRect();
      const px = Math.min(PAD.left + plotWidth, Math.max(PAD.left, event.clientX - rect.left));
      const endMz = xToMz(px);
      if (drag.moved && Math.abs(endMz - drag.startMz) > 1e-4) {
        const min = Math.min(drag.startMz, endMz);
        const max = Math.max(drag.startMz, endMz);
        const bins = countBinsInRange(mz, min, max);
        onSelectRange?.(min, max, bins);
      }
      setBrush(null);
      return;
    }

    if (!drag.moved && interactionMode === 'peak') {
      const halfWin = ((activeRange.max - activeRange.min) / Math.max(1, plotWidth)) * 12;
      const snapped = snapPeakInWindow(mz, intensities, drag.startMz, halfWin);
      if (snapped) onSelectPeak?.(snapped.mz, snapped.intensity);
    }
  };

  const cursorStyle = interactionMode === 'range'
    ? 'crosshair'
    : interactionMode === 'pan'
      ? 'grab'
      : 'pointer';

  const spanDecimals = activeRange.max - activeRange.min < 5 ? 4 : 2;

  return (
    <div ref={containerRef} className="spectrum-plot-shell">
      <div
        className="spectrum-plot-canvas-wrap"
        style={{height, cursor: cursorStyle}}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
          setBrush(null);
        }}
        onPointerLeave={() => {
          setHoverPeak(null);
          setHoverCursor(null);
        }}
        onDoubleClick={() => setRange({min: fullMin, max: fullMax})}
      >
        {mz.length ? (
          <>
            <canvas ref={canvasRef} className="spectrum-plot-canvas" />
            <svg className="spectrum-plot-svg" viewBox={`0 0 ${size.width} ${size.height}`}>
              {yTicks.map((tick) => {
                const y = valToY(tick);
                if (y < PAD.top - 2 || y > PAD.top + plotHeight + 2) return null;
                return (
                  <text key={`y-${tick}`} x={PAD.left - 6} y={y + 3} textAnchor="end" fill="#819b90" fontSize="9.5">
                    {formatIntensity(tick)}
                  </text>
                );
              })}

              {xTicks.map((tick) => {
                const x = mzToX(tick);
                if (x < PAD.left + 12 || x > PAD.left + plotWidth - 12) return null;
                return (
                  <text key={`x-${tick}`} x={x} y={PAD.top + plotHeight + 16} textAnchor="middle" fill="#819b90" fontSize="9.5">
                    {tick.toFixed(spanDecimals)}
                  </text>
                );
              })}

              {visiblePeaks.map((peak) => {
                const x = mzToX(peak.mz);
                const y = Math.max(PAD.top + 10, valToY(peak.intensity) - 7);
                if (x < PAD.left + 20 || x > PAD.left + plotWidth - 20) return null;
                return (
                  <g
                    key={`pk-${peak.index}`}
                    className="spectrum-plot-peak-btn"
                    opacity={0.86}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectPeak?.(peak.mz, peak.intensity);
                    }}
                  >
                    <circle cx={x} cy={valToY(peak.intensity)} r={2.5} fill="#6ee7b7" />
                    <text x={x} y={y} textAnchor="middle" fill="#b7ebd5" fontSize="9.5" fontWeight="600">
                      {formatMz(peak.mz, 3)}
                    </text>
                  </g>
                );
              })}

              {hoverCursor && (
                <line
                  x1={hoverCursor.x}
                  y1={PAD.top}
                  x2={hoverCursor.x}
                  y2={PAD.top + plotHeight}
                  stroke="rgba(167, 243, 208, 0.35)"
                  strokeDasharray="3 3"
                />
              )}

              {hoverPeak && !brush && (
                <circle
                  cx={mzToX(hoverPeak.mz)}
                  cy={valToY(hoverPeak.intensity)}
                  r={4.2}
                  fill="#10b981"
                  stroke="#ecfdf5"
                  strokeWidth={1.5}
                />
              )}

              {brushInfo && (
                <rect
                  x={mzToX(brushInfo.min)}
                  y={PAD.top}
                  width={Math.max(2, mzToX(brushInfo.max) - mzToX(brushInfo.min))}
                  height={plotHeight}
                  fill={brushInfo.overLimit ? 'rgba(245, 158, 11, 0.24)' : 'rgba(52, 211, 153, 0.22)'}
                  stroke={brushInfo.overLimit ? '#f59e0b' : '#34d399'}
                  strokeWidth={1.2}
                />
              )}
            </svg>

            {brushInfo ? (
              <div className="spectrum-plot-hud">
                <strong>[{formatMz(brushInfo.min, 4)} – {formatMz(brushInfo.max, 4)}]</strong>
                <span>Δ {formatMz(brushInfo.max - brushInfo.min, 4)} Da</span>
                {mode === 'profile' && (
                  <span className={brushInfo.overLimit ? 'spectrum-plot-hud-warn' : ''}>
                    {brushInfo.bins.toLocaleString()} / {maxWindowBins.toLocaleString()} bins
                  </span>
                )}
              </div>
            ) : hoverPeak ? (
              <div className="spectrum-plot-hud">
                <strong>m/z {formatMz(hoverPeak.mz, 4)}</strong>
                <span>{text('强度', 'Int')}: {formatIntensity(hoverPeak.intensity)}</span>
              </div>
            ) : null}

            <div className="spectrum-plot-hint">
              {interactionMode === 'range'
                ? text('拖拽框选 m/z 区间 · 滚轮缩放', 'Drag to brush m/z range · Wheel to zoom')
                : interactionMode === 'pan'
                  ? text('拖拽平移 · 滚轮缩放 · 双击复原', 'Drag to pan · Wheel to zoom · Double-click reset')
                  : text('点击峰值生成热图 · Shift+拖拽框选 · 滚轮缩放', 'Click peak for heatmap · Shift+Drag range · Wheel zoom')}
            </div>
          </>
        ) : (
          <div className="spectrum-plot-empty">{text('暂无光谱数据', 'No spectrum data loaded')}</div>
        )}
      </div>
    </div>
  );
}
