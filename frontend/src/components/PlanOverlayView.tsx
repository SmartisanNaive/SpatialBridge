import {type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Checkbox, Segmented, Slider, Spin, Tooltip} from 'antd';
import {Maximize2, X, ZoomIn, ZoomOut} from 'lucide-react';
import {apiUrl} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import {fitAffineMatrix} from '../planning';
import type {PlanInfo, PlanPair} from '../types';
import './PlanOverlayView.css';

type OverlayMode = 'blend' | 'swipe' | 'diff';

interface LoadedImages {
  board: HTMLImageElement;
  pre: HTMLImageElement;
  boardCyan: HTMLCanvasElement;
  preRed: HTMLCanvasElement;
}

interface ViewState {
  scale: number;
  tx: number;
  ty: number;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('load'));
    img.src = src;
  });
}

function tintGrayscale(img: HTMLImageElement, rScale: number, gScale: number, bScale: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    data[i] = lum * rScale;
    data[i + 1] = lum * gScale;
    data[i + 2] = lum * bScale;
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

interface PlanOverlayViewProps {
  id: string;
  info: PlanInfo;
  pairs: PlanPair[];
  onClose: () => void;
}

export function PlanOverlayView({id, info, pairs, onClose}: PlanOverlayViewProps) {
  const {t} = useI18n();
  const [mode, setMode] = useState<OverlayMode>('blend');
  const [opacity, setOpacity] = useState(50);
  const [swipeRatio, setSwipeRatio] = useState(0.5);
  const [showPairs, setShowPairs] = useState(true);
  const [images, setImages] = useState<LoadedImages | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<ViewState>({scale: 1, tx: 0, ty: 0});
  const fitScaleRef = useRef(1);
  const dragRef = useRef<{x: number; y: number; tx: number; ty: number} | null>(null);
  const swipeDragRef = useRef(false);

  const matrix = useMemo(() => fitAffineMatrix(pairs), [pairs]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage || !images || !matrix) return;

    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const {board, pre, boardCyan, preRed} = images;
    const {scale, tx, ty} = viewRef.current;
    const sBx = board.naturalWidth / info.board[0];
    const sBy = board.naturalHeight / info.board[1];
    const sPx = pre.naturalWidth / info.pre[0];
    const sPy = pre.naturalHeight / info.pre[1];

    const applyPreTransform = () => {
      ctx.setTransform(
        dpr * scale * matrix.a * (sBx / sPx),
        dpr * scale * matrix.b * (sBy / sPx),
        dpr * scale * matrix.c * (sBx / sPy),
        dpr * scale * matrix.d * (sBy / sPy),
        dpr * (tx + scale * matrix.tx * sBx),
        dpr * (ty + scale * matrix.ty * sBy),
      );
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = scale < 3;

    // Working plate is always the base layer underneath the warped micrograph.
    if (mode === 'diff') {
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty);
      ctx.drawImage(boardCyan, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      applyPreTransform();
      ctx.drawImage(preRed, 0, 0);
      ctx.restore();
    } else if (mode === 'swipe') {
      const splitX = Math.max(0, Math.min(w, w * swipeRatio));
      // Full working plate base layer
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty);
      ctx.drawImage(board, 0, 0);
      // Clip in CSS screen space before applying the warped micrograph transform.
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(splitX, 0, w - splitX, h);
      ctx.clip();
      applyPreTransform();
      ctx.drawImage(pre, 0, 0);
      ctx.restore();
    } else {
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty);
      ctx.drawImage(board, 0, 0);
      ctx.save();
      ctx.globalAlpha = opacity / 100;
      applyPreTransform();
      ctx.drawImage(pre, 0, 0);
      ctx.restore();
    }

    if (showPairs) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '600 11px var(--app-font, system-ui, sans-serif)';
      for (let i = 0; i < pairs.length; i += 1) {
        const [[px, py], [bx, by]] = pairs[i];
        const sx = tx + bx * sBx * scale;
        const sy = ty + by * sBy * scale;
        const wx = tx + (matrix.a * px + matrix.c * py + matrix.tx) * sBx * scale;
        const wy = ty + (matrix.b * px + matrix.d * py + matrix.ty) * sBy * scale;
        if (sx < -40 || sy < -40 || sx > w + 40 || sy > h + 40) continue;

        ctx.lineWidth = 2.5;
        ctx.strokeStyle = 'rgba(12, 18, 16, 0.85)';
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = '#369de5';
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#4ad2a3';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(wx - 4, wy);
        ctx.lineTo(wx + 4, wy);
        ctx.moveTo(wx, wy - 4);
        ctx.lineTo(wx, wy + 4);
        ctx.stroke();

        const label = `A${i + 1}`;
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(12, 18, 16, 0.9)';
        ctx.strokeText(label, sx + 8, sy - 6);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, sx + 8, sy - 6);
      }
    }
  }, [images, info.board, info.pre, matrix, mode, opacity, pairs, showPairs, swipeRatio]);

  const fitToView = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !images) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w <= 0 || h <= 0) return;
    const pad = 20;
    const s = Math.min(
      (w - pad * 2) / images.board.naturalWidth,
      (h - pad * 2) / images.board.naturalHeight,
    );
    const scale = Math.max(0.05, s);
    fitScaleRef.current = scale;
    viewRef.current = {
      scale,
      tx: (w - images.board.naturalWidth * scale) / 2,
      ty: (h - images.board.naturalHeight * scale) / 2,
    };
    draw();
  }, [draw, images]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const stage = stageRef.current;
    if (!stage || !images) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const anchorX = cx ?? w / 2;
    const anchorY = cy ?? h / 2;
    const prev = viewRef.current;
    const minScale = fitScaleRef.current * 0.5;
    const maxScale = fitScaleRef.current * 14;
    const nextScale = Math.min(maxScale, Math.max(minScale, prev.scale * factor));
    const ratio = nextScale / prev.scale;
    viewRef.current = {
      scale: nextScale,
      tx: anchorX - (anchorX - prev.tx) * ratio,
      ty: anchorY - (anchorY - prev.ty) * ratio,
    };
    draw();
  }, [draw, images]);

  const focusPair = useCallback((index: number) => {
    const stage = stageRef.current;
    const pair = pairs[index];
    if (!stage || !images || !pair) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const sBx = images.board.naturalWidth / info.board[0];
    const sBy = images.board.naturalHeight / info.board[1];
    const scale = fitScaleRef.current * 5;
    const targetX = pair[1][0] * sBx;
    const targetY = pair[1][1] * sBy;
    viewRef.current = {
      scale,
      tx: w / 2 - targetX * scale,
      ty: h / 2 - targetY * scale,
    };
    draw();
  }, [draw, images, info.board, pairs]);

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    setImages(null);
    const boardUrl = apiUrl(`/plans/${encodeURIComponent(id)}/preview/board?max_width=3200`);
    const preUrl = apiUrl(`/plans/${encodeURIComponent(id)}/preview/pre?max_width=3200`);
    Promise.all([loadImage(boardUrl), loadImage(preUrl)])
      .then(([board, pre]) => {
        if (!active) return;
        const boardCyan = tintGrayscale(board, 0, 1, 1);
        const preRed = tintGrayscale(pre, 1, 0, 0);
        setImages({board, pre, boardCyan, preRed});
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!images) return;
    fitToView();
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitToView());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [images, fitToView]);

  useEffect(() => {
    if (images) draw();
  }, [images, draw]);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage || !images) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
  }, [images, zoomAt]);

  const handleStagePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !images || swipeDragRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {x: e.clientX, y: e.clientY, tx: viewRef.current.tx, ty: viewRef.current.ty};
  }, [images]);

  const handleStagePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    viewRef.current = {
      ...viewRef.current,
      tx: dragRef.current.tx + (e.clientX - dragRef.current.x),
      ty: dragRef.current.ty + (e.clientY - dragRef.current.y),
    };
    draw();
  }, [draw]);

  const handleStagePointerEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  }, []);

  const updateSwipe = useCallback((clientX: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    setSwipeRatio(Math.min(1, Math.max(0, ratio)));
  }, []);

  const handleSwipeDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    swipeDragRef.current = true;
    updateSwipe(e.clientX);
  }, [updateSwipe]);

  const handleSwipeMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!swipeDragRef.current) return;
    e.stopPropagation();
    updateSwipe(e.clientX);
  }, [updateSwipe]);

  const handleSwipeEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    swipeDragRef.current = false;
  }, []);

  return (
    <section className="plan-viewport-card plan-overlay-card" aria-label={t.planning.overlayTitle}>
      <header className="plan-viewport-head plan-overlay-head">
        <div className="plan-overlay-head-left">
          <strong><TranslatedText text={t.planning.overlayTitle} /></strong>
          <Segmented<OverlayMode>
            size="small"
            value={mode}
            onChange={setMode}
            className="plan-overlay-segmented"
            options={[
              {value: 'blend', label: <TranslatedText text={t.planning.overlayBlend} />},
              {value: 'swipe', label: <TranslatedText text={t.planning.overlaySwipe} />},
              {value: 'diff', label: <TranslatedText text={t.planning.overlayDiff} />},
            ]}
          />
          {mode === 'blend' && (
            <div className="plan-overlay-opacity">
              <span><TranslatedText text={t.planning.overlayOpacity} /></span>
              <Slider
                min={0}
                max={100}
                value={opacity}
                onChange={setOpacity}
                tooltip={{formatter: (v) => `${v}%`}}
              />
              <small>{opacity}%</small>
            </div>
          )}
          {mode === 'diff' && (
            <span className="plan-overlay-diff-hint">
              <TranslatedText text={t.planning.overlayDiffHint} />
            </span>
          )}
        </div>

        <div className="plan-viewport-actions">
          <Checkbox
            className="plan-overlay-check"
            checked={showPairs}
            onChange={(e) => setShowPairs(e.target.checked)}
          >
            <TranslatedText text={t.planning.overlayShowPairs} />
          </Checkbox>
          <Tooltip title={t.planning.zoomOut}>
            <button type="button" className="plan-vp-btn" onClick={() => zoomAt(1 / 1.25)} aria-label={t.planning.zoomOut}>
              <ZoomOut size={13} />
            </button>
          </Tooltip>
          <Tooltip title={t.planning.zoomIn}>
            <button type="button" className="plan-vp-btn" onClick={() => zoomAt(1.25)} aria-label={t.planning.zoomIn}>
              <ZoomIn size={13} />
            </button>
          </Tooltip>
          <Tooltip title={t.planning.fitView}>
            <button type="button" className="plan-vp-btn" onClick={fitToView} aria-label={t.planning.fitView}>
              <Maximize2 size={13} />
            </button>
          </Tooltip>
          <Tooltip title={t.common.cancel}>
            <button type="button" className="plan-vp-btn" onClick={onClose} aria-label={t.common.cancel}>
              <X size={14} />
            </button>
          </Tooltip>
        </div>
      </header>

      <div
        ref={stageRef}
        className="plan-viewport-body plan-overlay-stage"
        onWheel={handleWheel}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerEnd}
        onPointerCancel={handleStagePointerEnd}
      >
        {loadFailed ? (
          <div className="plan-overlay-center">
            <Alert type="error" showIcon message={<TranslatedText text={t.planning.overlayLoadFailed} />} />
          </div>
        ) : !images ? (
          <div className="plan-overlay-center">
            <Spin />
          </div>
        ) : (
          <>
            <canvas ref={canvasRef} className="plan-overlay-canvas-view" />
            {mode === 'swipe' && (
              <>
                <div className="plan-overlay-swipe-label is-left">
                  <TranslatedText text={t.planning.boardTitle} />
                </div>
                <div className="plan-overlay-swipe-label is-right">
                  <TranslatedText text={t.planning.micrographTitle} />
                </div>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(swipeRatio * 100)}
                  tabIndex={0}
                  className="plan-overlay-swipe-handle"
                  style={{left: `${swipeRatio * 100}%`}}
                  onPointerDown={handleSwipeDown}
                  onPointerMove={handleSwipeMove}
                  onPointerUp={handleSwipeEnd}
                  onPointerCancel={handleSwipeEnd}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') setSwipeRatio((r) => Math.max(0, r - 0.05));
                    else if (e.key === 'ArrowRight') setSwipeRatio((r) => Math.min(1, r + 0.05));
                  }}
                />
              </>
            )}
          </>
        )}
      </div>

      {pairs.length > 0 && images && (
        <div className="plan-overlay-jumps">
          <button type="button" className="plan-overlay-jump-btn" onClick={fitToView}>
            <TranslatedText text={t.planning.overlayFullView} />
          </button>
          {pairs.map((_, i) => (
            <button key={i} type="button" className="plan-overlay-jump-btn" onClick={() => focusPair(i)}>
              A{i + 1}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
