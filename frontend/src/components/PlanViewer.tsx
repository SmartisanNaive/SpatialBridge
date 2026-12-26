import {forwardRef, useEffect, useImperativeHandle, useRef} from 'react';
import OpenSeadragon from 'openseadragon';
import {apiUrl} from '../api';
import type {AcquisitionTarget, PlanInfo, PlanPair, PlanPoint, PlanRole} from '../types';

export interface PlanViewerHandle {
  fit: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

export interface PlanViewerFocus {
  point: PlanPoint;
  seq: number;
}

interface Props {
  id: string;
  role: PlanRole;
  info: PlanInfo;
  anchors: PlanPoint[];
  records: AcquisitionTarget[];
  warnings: Set<number>;
  review: boolean;
  targets: PlanPoint[];
  valid?: boolean[];
  selected: number;
  hoveredTarget?: number;
  editingAnchorIndex?: number;
  focus?: PlanViewerFocus;
  sampleOffsets?: PlanPoint[];
  showSamples: boolean;
  footprint?: PlanPair;
  coverageOffsets?: PlanPoint[];
  idealOffsets?: PlanPoint[];
  exportRegions?: PlanPoint[][];
  originals?: PlanPoint[][];
  cursorMode?: 'browse' | 'anchors' | 'targets' | 'move';
  onWindow?: (bounds: number[]) => void;
  onPick: (point: PlanPoint) => void;
  onHover?: (point: PlanPoint | null) => void;
  onZoomChange?: (zoomPercent: number) => void;
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string) {
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(12, 18, 16, 0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function paint(viewer: OpenSeadragon.Viewer, canvas: HTMLCanvasElement, props: Props) {
  if (!viewer.world.getItemCount()) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;

  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '600 11.5px var(--app-font, system-ui, sans-serif)';

  const pixel = ([x, y]: PlanPoint) =>
    viewer.viewport.imageToViewerElementCoordinates(new OpenSeadragon.Point(x, y));
  const scale = viewer.viewport.viewportToImageZoom(viewer.viewport.getZoom(true));

  const viewRect = viewer.viewport.viewportToImageRectangle(viewer.viewport.getBounds(true));
  const pad = 96 / Math.max(scale, 0.005);
  const minX = viewRect.x - pad;
  const minY = viewRect.y - pad;
  const maxX = viewRect.x + viewRect.width + pad;
  const maxY = viewRect.y + viewRect.height + pad;
  const inBounds = ([px, py]: PlanPoint) => px >= minX && px <= maxX && py >= minY && py <= maxY;

  const outline = (region: PlanPoint[]) => {
    if (region.length < 2) return;
    ctx.beginPath();
    for (let j = 0; j < region.length; j += 1) {
      const q = pixel(region[j]);
      if (j === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    }
    ctx.closePath();
    ctx.stroke();
  };

  const marker = (
    p: PlanPoint,
    label: string,
    color: string,
    options?: {active?: boolean; ringColor?: string; showLabel?: boolean; labelBoxes?: Array<[number, number, number, number]>},
  ) => {
    const {x, y} = pixel(p);
    if (x < -48 || y < -48 || x > w + 48 || y > h + 48) return;
    const active = options?.active ?? false;
    const radius = active ? 7.5 : 5;

    ctx.lineWidth = active ? 4 : 3;
    ctx.strokeStyle = 'rgba(10, 16, 14, 0.85)';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = options?.ringColor ?? color;
    ctx.lineWidth = active ? 2.5 : 1.6;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.fillRect(x - 1.25, y - 1.25, 2.5, 2.5);

    if (options?.showLabel !== false && label) {
      let lx = x + radius + 4;
      let ly = y - radius + 1;
      if (options?.labelBoxes) {
        const tw = ctx.measureText(label).width;
        const th = 13;
        const candidates: Array<[number, number]> = [
          [x + radius + 4, y - radius + 1],
          [x - radius - 4 - tw, y - radius + 1],
          [x + radius + 4, y + radius + 10],
          [x - radius - 4 - tw, y + radius + 10],
        ];
        const overlaps = (bx: number, by: number) =>
          options.labelBoxes!.some(([ax0, ay0, ax1, ay1]) => bx < ax1 && bx + tw > ax0 && by - th < ay1 && by > ay0);
        const picked = candidates.find(([cx, cy]) => !overlaps(cx, cy));
        if (picked) {
          [lx, ly] = picked;
        }
        options.labelBoxes.push([lx - 2, ly - th, lx + tw + 2, ly + 2]);
      }
      drawLabel(ctx, label, lx, ly, '#ffffff');
    }
  };

  // Original template areas (dotted violet)
  if (props.originals?.length) {
    ctx.save();
    ctx.strokeStyle = '#d5afff';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([2, 3]);
    for (const region of props.originals) {
      if (region.some(inBounds)) outline(region);
    }
    ctx.restore();
  }

  // TeachPoints on plate
  if (props.role === 'board') {
    for (let i = 0; i < props.info.teach.length; i += 1) {
      const p = props.info.teach[i];
      if (inBounds(p)) marker(p, `T${i + 1}`, '#ce8621');
    }
  }

  // Landmarks
  const anchorLabelBoxes: Array<[number, number, number, number]> = [];
  for (let i = 0; i < props.anchors.length; i += 1) {
    const p = props.anchors[i];
    if (!inBounds(p)) continue;
    const isEditing = props.editingAnchorIndex === i;
    marker(p, `A${i + 1}`, isEditing ? '#ffd166' : '#369de5', {
      active: isEditing,
      labelBoxes: anchorLabelBoxes,
    });
  }

  // Targets + footprints + export polygons with culling & label decluttering
  const offsets: PlanPoint[] = props.sampleOffsets ?? [[0, 0]];
  const reach = offsets.reduce((max, [x, y]) => Math.max(max, Math.abs(x), Math.abs(y)), 0)
    + (props.footprint ? Math.max(...props.footprint.map((axis) => Math.hypot(...axis))) : 0);
  const declutterLabels = props.targets.length > 40;
  const labelGrid = declutterLabels ? new Set<string>() : null;
  const canPlaceLabel = (sx: number, sy: number) => {
    if (!labelGrid) return true;
    const gx = Math.floor(sx / 44);
    const gy = Math.floor(sy / 18);
    const key = `${gx}:${gy}`;
    if (labelGrid.has(key)) return false;
    labelGrid.add(key);
    return true;
  };

  for (let i = 0; i < props.targets.length; i += 1) {
    const p = props.targets[i];
    const row = props.records[i];
    if (!row || (!row.enabled && props.review)) continue;
    const ideal = row.enabled ? props.idealOffsets : undefined;
    const region = row.enabled ? props.exportRegions?.[i] : undefined;
    const pointVisible = inBounds(p);
    if (!pointVisible && (p[0] + reach < minX || p[0] - reach > maxX || p[1] + reach < minY || p[1] - reach > maxY)
        && !region?.some(inBounds) &&
        !ideal?.some(([dx, dy]) => inBounds([p[0] + dx, p[1] + dy]))) continue;

    const isSelected = i === props.selected;
    const isHovered = i === props.hoveredTarget;
    const isOut = props.valid?.[i] === false;

    if (row.enabled && props.coverageOffsets) {
      ctx.strokeStyle = '#68e1ed';
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1.5;
      outline(props.coverageOffsets.map(([dx, dy]) => [p[0] + dx, p[1] + dy]));
      ctx.setLineDash([]);
    }
    if (ideal) {
      ctx.strokeStyle = '#f0faf6';
      ctx.lineWidth = isSelected ? 2 : 1.25;
      outline(ideal.map(([dx, dy]) => [p[0] + dx, p[1] + dy]));
    }
    if (region) {
      ctx.strokeStyle = '#ffab50';
      ctx.lineWidth = isSelected ? 2.25 : 1.5;
      ctx.setLineDash([6, 4]);
      outline(region);
      ctx.setLineDash([]);
    }

    if (row.enabled && props.footprint) {
      for (const [dx, dy] of offsets) {
        const {x, y} = pixel([p[0] + dx, p[1] + dy]);
        const [[a, b], [c, d]] = props.footprint;
        ctx.save();
        ctx.beginPath();
        ctx.transform(a * scale, c * scale, b * scale, d * scale, x, y);
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.restore();
        ctx.fillStyle = isOut ? 'rgba(255, 110, 96, 0.24)' : 'rgba(255, 114, 140, 0.28)';
        ctx.fill();
        ctx.strokeStyle = isOut ? 'rgba(255, 130, 118, 0.8)' : 'rgba(255, 172, 192, 0.72)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (row.enabled && props.sampleOffsets && props.showSamples) {
      const spacing = Math.min(...[1, 3].map((index) => Math.hypot(...offsets[index]))) * scale;
      for (const [index, [dx, dy]] of offsets.entries()) {
        if (index === 4) continue; // P05 uses the existing target marker.
        const {x, y} = pixel([p[0] + dx, p[1] + dy]);
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#102320';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#ffefab';
        ctx.fill();
        if ((isSelected || isHovered) && spacing > 46) {
          const label = `P0${index + 1}`;
          ctx.strokeText(label, x + 5, y - 4);
          ctx.fillText(label, x + 5, y - 4);
        }
      }
    }

    if (pointVisible) {
      const {x, y} = pixel(p);
      const showLabel = isSelected || isHovered || canPlaceLabel(x, y);
      const warning = isOut || props.warnings.has(i);
      const color = !row.enabled ? '#ddd' : warning ? '#ff7b72' : isSelected ? '#ff98b3' : '#22b080';
      marker(p, `${!row.enabled ? '×' : warning ? '!' : ''}${row.id}`, color, {
        active: isSelected || isHovered,
        ringColor: isHovered && !isSelected ? '#ffffff' : undefined,
        showLabel,
      });
    }
  }
}

const PlanViewer = forwardRef<PlanViewerHandle, Props>(function PlanViewer(props, ref) {
  const element = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<OpenSeadragon.Viewer | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const pendingFocus = useRef<PlanViewerFocus | null>(null);

  const {id, info, role, focus, cursorMode = 'browse'} = props;

  useImperativeHandle(ref, () => ({
    fit: () => {
      viewer.current?.viewport.goHome(false);
    },
    zoomIn: () => {
      const osd = viewer.current;
      if (!osd?.world.getItemCount()) return;
      osd.viewport.zoomBy(1.5);
      osd.viewport.applyConstraints();
    },
    zoomOut: () => {
      const osd = viewer.current;
      if (!osd?.world.getItemCount()) return;
      osd.viewport.zoomBy(1 / 1.5);
      osd.viewport.applyConstraints();
    },
  }));

  useEffect(() => {
    const container = element.current;
    if (!container) return;
    const [width, height] = info[role];
    const osd = OpenSeadragon({
      element: container,
      prefixUrl: '/openseadragon/images/',
      showNavigator: true,
      navigatorPosition: 'BOTTOM_RIGHT',
      navigatorAutoFade: false,
      navigatorOpacity: 0.9,
      showNavigationControl: false,
      showRotationControl: false,
      animationTime: 0.34,
      imageLoaderLimit: 3,
      maxZoomPixelRatio: 50,
      gestureSettingsMouse: {clickToZoom: false, dblClickToZoom: false},
      gestureSettingsTouch: {clickToZoom: false, dblClickToZoom: false},
      ...({tileRetryMax: 3, tileRetryDelay: 1200} as object),
      tileSources: {
        width,
        height,
        tileSize: info.tileSize,
        minLevel: 0,
        maxLevel: Math.ceil(Math.log2(Math.max(width, height))),
        getTileUrl: (level: number, x: number, y: number) =>
          apiUrl(`/plans/${encodeURIComponent(id)}/tiles/${role}/${level}/${x}/${y}.png`),
      },
    });
    viewer.current = osd;

    const redraw = () => {
      if (overlay.current) paint(osd, overlay.current, latest.current);
    };
    const reportWindow = () => {
      if (!osd.world.getItemCount()) return;
      if (latest.current.onWindow) {
        const rect = osd.viewport.viewportToImageRectangle(osd.viewport.getBounds(true));
        latest.current.onWindow([rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]);
      }
      if (latest.current.onZoomChange) {
        const z = osd.viewport.viewportToImageZoom(osd.viewport.getZoom(true));
        latest.current.onZoomChange(Math.round(z * 100));
      }
    };

    const applyFocus = (target: PlanViewerFocus) => {
      if (!osd.world.getItemCount()) {
        pendingFocus.current = target;
        return;
      }
      const vpPoint = osd.viewport.imageToViewportCoordinates(
        new OpenSeadragon.Point(target.point[0], target.point[1]),
      );
      const targetZoom = Math.max(
        osd.viewport.getZoom(true),
        osd.viewport.imageToViewportZoom(role === 'pre' ? 2 : 6),
      );
      osd.viewport.panTo(vpPoint, false);
      osd.viewport.zoomTo(targetZoom, undefined, false);
    };

    osd.addHandler('open', () => {
      reportWindow();
      redraw();
      if (pendingFocus.current) {
        const next = pendingFocus.current;
        pendingFocus.current = null;
        applyFocus(next);
      }
    });
    osd.addHandler('animation-finish', reportWindow);
    osd.addHandler('zoom', reportWindow);
    osd.addHandler('after-resize' as keyof OpenSeadragon.ViewerEventMap, () => {
      reportWindow();
      redraw();
    });
    osd.addHandler('update-viewport', redraw);
    osd.addHandler('animation', redraw);
    osd.addHandler('canvas-click', (event) => {
      event.preventDefaultAction = true;
      if (!event.quick || !osd.world.getItemCount()) return;
      const {x, y} = osd.viewport.viewerElementToImageCoordinates(event.position);
      if (x >= 0 && x < width && y >= 0 && y < height) {
        latest.current.onPick([x, y]);
      }
    });

    const handleMouseMove = (event: MouseEvent) => {
      if (!osd.world.getItemCount() || !latest.current.onHover) return;
      const rect = container.getBoundingClientRect();
      const pos = new OpenSeadragon.Point(event.clientX - rect.left, event.clientY - rect.top);
      const {x, y} = osd.viewport.viewerElementToImageCoordinates(pos);
      if (x >= 0 && x < width && y >= 0 && y < height) {
        latest.current.onHover([x, y]);
      } else {
        latest.current.onHover(null);
      }
    };
    const handleMouseLeave = () => {
      latest.current.onHover?.(null);
    };

    container.addEventListener('mousemove', handleMouseMove);
    container.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      container.removeEventListener('mousemove', handleMouseMove);
      container.removeEventListener('mouseleave', handleMouseLeave);
      osd.destroy();
      viewer.current = null;
    };
  }, [id, info, role]);

  useEffect(() => {
    if (viewer.current && overlay.current) {
      paint(viewer.current, overlay.current, latest.current);
    }
  }, [
    id,
    role,
    info,
    props.anchors,
    props.records,
    props.review,
    props.warnings,
    props.targets,
    props.valid,
    props.selected,
    props.hoveredTarget,
    props.editingAnchorIndex,
    props.sampleOffsets,
    props.showSamples,
    props.footprint,
    props.coverageOffsets,
    props.idealOffsets,
    props.exportRegions,
    props.originals,
  ]);

  useEffect(() => {
    const osd = viewer.current;
    if (!focus) return;
    if (!osd?.world.getItemCount()) {
      pendingFocus.current = focus;
      return;
    }
    const vpPoint = osd.viewport.imageToViewportCoordinates(
      new OpenSeadragon.Point(focus.point[0], focus.point[1]),
    );
    const targetZoom = Math.max(
      osd.viewport.getZoom(true),
      osd.viewport.imageToViewportZoom(role === 'pre' ? 2 : 6),
    );
    osd.viewport.panTo(vpPoint, false);
    osd.viewport.zoomTo(targetZoom, undefined, false);
  }, [focus, role]);

  return (
    <div className="plan-view" data-cursor={cursorMode}>
      <div ref={element} className="plan-osd-host" />
      <canvas ref={overlay} className="plan-overlay-canvas" />
    </div>
  );
});

export default PlanViewer;
