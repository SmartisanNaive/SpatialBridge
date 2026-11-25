import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, LayoutGroup, motion} from 'motion/react';
import {
  Alert,
  Button,
  Collapse,
  Descriptions,
  Drawer,
  Dropdown,
  Input,
  Select,
  Spin,
  Slider,
  Switch,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  AimOutlined,
  AppstoreOutlined,
  CheckCircleFilled,
  CloseOutlined,
  CompressOutlined,
  DownloadOutlined,
  FileSearchOutlined,
  HeatMapOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  SettingOutlined,
  SlidersOutlined,
  SwapOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import {projectName, selectInitialViewport} from '../flow';
import {AppHeader} from './AppHeader';
import GlassSurface from './GlassSurface';
import './Workbench.css';
import type {
  Project,
  Viewport,
  WorkspaceSettings,
  SavedViewResponse,
  ViewLayer,
  ViewMode,
  ManualPoint,
  GridPoint,
  SpotOverlayResponse,
  NearestSpot,
  HeatmapColors,
} from '../types';
import {apiUrl, apiFetch, errorText} from '../api';
import {
  spotNumber,
  manualPointsFromView,
  methodLabel,
  limitationLabel,
  qualityLabel,
} from '../utils';
import {TranslatedText, useI18n} from '../i18n';
import {CanvasViewer} from './CanvasViewer';
import {SpectraPanel} from './SpectraPanel';
import {SpectrumDock, type IonTargetSpec} from './SpectrumDock';
import {SpotSpectrum} from './SpotSpectrum';
import SpotlightCard from './SpotlightCard';
import ScrubField from './ScrubField';
import {Badge} from '@/components/ui/badge';
import {Button as ShadcnButton} from '@/components/ui/button';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {TooltipProvider} from '@/components/ui/tooltip';
import {Activity, Crosshair, ScanLine} from 'lucide-react';
import {
  buildIonHeatmapColors,
  COLORMAP_IDS,
  colormapGradientCss,
  formatIntensity,
  type ColormapId,
  type IonExtractionResult,
  type IonHeatmapConfig,
  type ScaleMode,
} from '../ionHeatmap';
import {rangeToIonTarget} from '../spectrumUtils';

const EMPTY_HEATMAP_COLORS: HeatmapColors = new Map();

export function ToolButton({
  icon,
  label,
  onClick,
  active = false,
  disabled = false,
  shortcut,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  shortcut?: string;
}) {
  return (
    <Tooltip title={shortcut ? `${label} · ${shortcut}` : label} placement="top">
      <button type="button" className={`tool-button${active ? ' is-active' : ''}`} onClick={onClick} disabled={disabled}>
        <span className="tool-button-icon">{icon}</span>
        <span><TranslatedText text={label} /></span>
      </button>
    </Tooltip>
  );
}

export function Workbench({project, onHome}: {project: Project; onHome: () => void}) {
  const {t, language, toggleLanguage} = useI18n();
  const [layer, setLayer] = useState<ViewLayer>('pre');
  const [viewport, setViewport] = useState<Viewport>({});
  const [pixelsPerImagePixel, setPixelsPerImagePixel] = useState(0);
  const [viewerInitial, setViewerInitial] = useState<Viewport>();
  const [viewLoaded, setViewLoaded] = useState(false);
  const [gridPoints, setGridPoints] = useState<GridPoint[]>([]);
  const [gridSampled, setGridSampled] = useState(false);
  const [autoPitTotal, setAutoPitTotal] = useState(0);
  const [selectedSpot, setSelectedSpot] = useState<NearestSpot | null>(null);
  const [spotLoading, setSpotLoading] = useState(false);
  const [manualPoints, setManualPoints] = useState<ManualPoint[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 680);
  const [reportOpen, setReportOpen] = useState(false);
  const [spectraOpen, setSpectraOpen] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [showPits, setShowPits] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(86);
  const [heatmapOpacity, setHeatmapOpacity] = useState(75);
  const [spectraAvailable, setSpectraAvailable] = useState<boolean | null>(null);
  const [spectraVersion, setSpectraVersion] = useState(0);
  const [ionData, setIonData] = useState<IonExtractionResult | null>(null);
  const [ionConfig, setIonConfig] = useState<IonHeatmapConfig>({
    channelIndex: 0,
    colormap: 'viridis',
    scaleMode: 'p99',
    hideZeros: false,
  });
  const [showIonHeatmap, setShowIonHeatmap] = useState(false);
  const [ionLoading, setIonLoading] = useState(false);
  const [ionError, setIonError] = useState('');
  const [quickInputMode, setQuickInputMode] = useState<'peak' | 'range'>('peak');
  const [quickMz, setQuickMz] = useState('726.5025');
  const [quickRangeMin, setQuickRangeMin] = useState('726.45');
  const [quickRangeMax, setQuickRangeMax] = useState('726.55');
  const [quickTolerance, setQuickTolerance] = useState(5);
  const [quickUnit, setQuickUnit] = useState<'ppm' | 'Da'>('ppm');
  const [quickAggregation, setQuickAggregation] = useState<'sum' | 'max'>('sum');
  const [spectrumDockOpen, setSpectrumDockOpen] = useState(false);
  const ionRequestRef = useRef(0);
  const [mode, setMode] = useState<ViewMode>('single');
  const [comparePosition, setComparePosition] = useState(50);
  const [swapLayers, setSwapLayers] = useState(false);
  const [lensSize, setLensSize] = useState(220);
  const [lensOverlap, setLensOverlap] = useState(90);
  const [lensFixed, setLensFixed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const viewportRef = useRef<Viewport>({});
  const sessionHydratedRef = useRef(false);
  const sessionPersistRef = useRef<(() => void) | null>(null);
  const spotRequestRef = useRef(0);
  const sessionKey = `spatialbridge:session:${project.id}`;
  const [messageApi, holder] = message.useMessage();
  const report = project.report;
  const mapping = report?.spatial_mapping;
  const maldiAvailable = Boolean(mapping?.available && mapping.spot_cache);
  const valueFields = mapping?.value_fields?.length ? mapping.value_fields : (report?.maldi_data?.value_fields ?? []);
  const selectedFieldKey = valueFields[0]?.key ?? '';

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const key = event.key.toLowerCase();
      const action = key === '+' || key === '=' ? 'spatialbridge-zoom-in'
        : key === '-' || key === '_' ? 'spatialbridge-zoom-out'
          : key === 'h' ? 'spatialbridge-fit'
            : key === 'l' ? 'spatialbridge-locate' : null;
      if (!action) return;
      event.preventDefault();
      window.dispatchEvent(new Event(action));
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  useEffect(() => () => {
    // A point lookup can outlive the project route. Incrementing the token
    // prevents its response from reopening a detail panel for a stale view.
    spotRequestRef.current += 1;
  }, []);


  useEffect(() => {
    const available = Boolean(project?.status === 'ready' && maldiAvailable);
    setAutoPitTotal(mapping?.detected_pit_count ?? 0);
    if (!available) {
      setGridPoints([]);
      setGridSampled(false);
      return;
    }
    let active = true;
    apiFetch<SpotOverlayResponse>(`/projects/${project!.id}/spots/overlay?mapped=true&raster=${mapping?.primary_raster ?? 0}`)
      .then((result) => {
        if (!active) return;
        setGridPoints(result.items);
        setGridSampled(result.sampled);
        setAutoPitTotal(result.detected_total);
      })
      .catch((error) => {
        if (active) messageApi.error(t.workbench.failedLoadSpots(errorText(error, language)));
      });
    return () => { active = false; };
  }, [maldiAvailable, mapping?.detected_pit_count, mapping?.primary_raster, messageApi, project?.id, project?.status]);

  useEffect(() => {
    ionRequestRef.current += 1;
    setIonData(null);
    setShowIonHeatmap(false);
    setIonLoading(false);
    setIonError('');
    setSpectrumDockOpen(false);
    setIonConfig({channelIndex: 0, colormap: 'viridis', scaleMode: 'p99', hideZeros: false});
    return () => {
      ionRequestRef.current += 1;
    };
  }, [project.id]);

  useEffect(() => {
    let active = true;
    if (project.status !== 'ready' || !maldiAvailable) {
      setSpectraAvailable(null);
      return () => { active = false; };
    }
    apiFetch<{available?: boolean}>(`/projects/${encodeURIComponent(project.id)}/spectra`)
      .then((res) => { if (active) setSpectraAvailable(Boolean(res.available)); })
      .catch(() => { if (active) setSpectraAvailable(null); });
    return () => { active = false; };
  }, [project.id, project.status, maldiAvailable, spectraVersion]);

  const ionBuilt = useMemo(
    () => (ionData ? buildIonHeatmapColors(ionData, ionConfig, mapping?.primary_raster ?? 0) : null),
    [ionData, ionConfig, mapping?.primary_raster],
  );
  const canvasShowHeatmap = Boolean(showIonHeatmap && ionBuilt);
  const canvasHeatmapColors = ionBuilt ? ionBuilt.colors : EMPTY_HEATMAP_COLORS;
  const activeIonChannel = ionData ? (ionData.channels[ionConfig.channelIndex] ?? ionData.channels[0]) : undefined;

  const handleApplyIonHeatmap = (data: IonExtractionResult, channelIndex: number) => {
    const safeIdx = Math.min(Math.max(0, channelIndex), Math.max(0, data.channels.length - 1));
    setIonData(data);
    setIonConfig((prev) => ({...prev, channelIndex: safeIdx}));
    setShowIonHeatmap(true);
    setIonError('');
    setSpectraOpen(false);
    const channel = data.channels[safeIdx];
    if (channel) {
      setQuickMz(String(channel.mz));
      setQuickTolerance(channel.tolerance);
      setQuickUnit(channel.unit);
      setQuickRangeMin(channel.mz_min.toFixed(4));
      setQuickRangeMax(channel.mz_max.toFixed(4));
      messageApi.success(t.workbench.ionHeatmapApplied(`${channel.mz} (±${channel.tolerance} ${channel.unit})`));
    }
  };

  const extractIonTargets = async (targets: IonTargetSpec[], append = false) => {
    const existingTargets: IonTargetSpec[] = append && ionData?.channels.length
      ? ionData.channels.map((c) => ({mz: c.mz, tolerance: c.tolerance, unit: c.unit}))
      : [];
    const merged = [...existingTargets];
    for (const target of targets) {
      if (merged.length >= 32) break;
      const duplicate = merged.findIndex(
        (item) => Math.abs(item.mz - target.mz) < 1e-6 && item.tolerance === target.tolerance && item.unit === target.unit,
      );
      if (duplicate === -1) merged.push(target);
    }
    if (!merged.length) return;
    const focusIndex = append && merged.length > existingTargets.length ? merged.length - 1 : 0;

    const token = ++ionRequestRef.current;
    setIonLoading(true);
    setIonError('');
    try {
      const result = await apiFetch<IonExtractionResult>(`/projects/${encodeURIComponent(project.id)}/spectra/ions`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          targets: merged,
          aggregation: quickAggregation,
          normalization: ionData?.normalization ?? null,
          region: ionData?.region ?? null,
        }),
      });
      if (token !== ionRequestRef.current) return;
      handleApplyIonHeatmap(result, focusIndex);
    } catch (error) {
      if (token === ionRequestRef.current) setIonError(t.workbench.ionHeatmapFailed(errorText(error, language)));
    } finally {
      if (token === ionRequestRef.current) setIonLoading(false);
    }
  };

  const generateQuickIonHeatmap = async () => {
    if (quickInputMode === 'range') {
      const min = Number(quickRangeMin.trim());
      const max = Number(quickRangeMax.trim());
      if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= min) {
        setIonError(language === 'zh' ? '请输入有效的起止 m/z 区间。' : 'Enter valid min and max m/z values.');
        return;
      }
      const target = rangeToIonTarget(min, max);
      await extractIonTargets([{mz: target.mz, tolerance: target.tolerance, unit: 'Da'}], false);
      return;
    }
    const mzVal = Number(quickMz.trim());
    if (!Number.isFinite(mzVal) || mzVal <= 0 || !Number.isFinite(quickTolerance) || quickTolerance < 0) {
      setIonError(language === 'zh' ? '请输入有效的正数 m/z 和非负容差。' : 'Enter a positive m/z and nonnegative tolerance.');
      return;
    }
    await extractIonTargets([{mz: mzVal, tolerance: quickTolerance, unit: quickUnit}], false);
  };

  useEffect(() => {
    if (project.status !== 'ready') {
      setViewLoaded(false);
      setSelectedSpot(null);
      setSpotLoading(false);
      return;
    }
    let active = true;
    let sessionRaw: string | null = null;
    try { sessionRaw = window.sessionStorage.getItem(sessionKey); } catch { sessionRaw = null; }
    let session: {viewport?: Viewport; settings?: Partial<WorkspaceSettings>} | null = null;
    try { session = sessionRaw ? JSON.parse(sessionRaw) : null; } catch { session = null; }
    // Continue the current tab's session without reusing an explicit saved view.
    // Read legacy records only to preserve existing manual annotations.
    apiFetch<SavedViewResponse>(`/projects/${project.id}/view`)
      .then((saved) => {
        if (!active) return;
        const next = selectInitialViewport(session) as Viewport;
        const settings = session?.settings ?? {};
        const nextLayer: ViewLayer = settings.layer === 'after' || settings.layer === 'pre'
          ? settings.layer
          : next.layer === 'after' ? 'after' : 'pre';
        setManualPoints(manualPointsFromView(saved));
        viewportRef.current = next;
        setViewport(next);
        setViewerInitial({...next, layer: nextLayer});
        setLayer(nextLayer);
        if (settings.mode === 'single' || settings.mode === 'compare' || settings.mode === 'lens') setMode(settings.mode);
        if (typeof settings.swapLayers === 'boolean') setSwapLayers(settings.swapLayers);
        if (typeof settings.comparePosition === 'number') setComparePosition(settings.comparePosition);
        if (typeof settings.lensSize === 'number') setLensSize(settings.lensSize);
        if (typeof settings.lensOverlap === 'number') setLensOverlap(settings.lensOverlap);
        if (typeof settings.lensFixed === 'boolean') setLensFixed(settings.lensFixed);
        if (typeof settings.showGrid === 'boolean') setShowGrid(settings.showGrid);
        if (typeof settings.showPits === 'boolean') setShowPits(settings.showPits);
        if (typeof settings.overlayOpacity === 'number') setOverlayOpacity(settings.overlayOpacity);
        if (typeof settings.sidebarOpen === 'boolean') setSidebarOpen(settings.sidebarOpen);
        if (typeof settings.reducedMotion === 'boolean') setReducedMotion(settings.reducedMotion);
        sessionHydratedRef.current = true;
        setSelectedSpot(null);
      })
      .catch(() => {
        if (!active) return;
        setManualPoints([]);
        // If the service is temporarily unavailable, keep the tab-local
        // session usable instead of replacing it with a blank full view.
        const next = selectInitialViewport(session) as Viewport;
        const settings = session?.settings ?? {};
        const nextLayer: ViewLayer = settings.layer === 'after' || settings.layer === 'pre'
          ? settings.layer
          : next.layer === 'after' ? 'after' : 'pre';
        viewportRef.current = next;
        setViewport(next);
        setViewerInitial({...next, layer: nextLayer});
        setLayer(nextLayer);
        if (settings.mode === 'single' || settings.mode === 'compare' || settings.mode === 'lens') setMode(settings.mode);
        if (typeof settings.swapLayers === 'boolean') setSwapLayers(settings.swapLayers);
        if (typeof settings.comparePosition === 'number') setComparePosition(settings.comparePosition);
        if (typeof settings.lensSize === 'number') setLensSize(settings.lensSize);
        if (typeof settings.lensOverlap === 'number') setLensOverlap(settings.lensOverlap);
        if (typeof settings.lensFixed === 'boolean') setLensFixed(settings.lensFixed);
        if (typeof settings.showGrid === 'boolean') setShowGrid(settings.showGrid);
        if (typeof settings.showPits === 'boolean') setShowPits(settings.showPits);
        if (typeof settings.overlayOpacity === 'number') setOverlayOpacity(settings.overlayOpacity);
        if (typeof settings.sidebarOpen === 'boolean') setSidebarOpen(settings.sidebarOpen);
        if (typeof settings.reducedMotion === 'boolean') setReducedMotion(settings.reducedMotion);
        sessionHydratedRef.current = true;
        setSelectedSpot(null);
      })
      .finally(() => { if (active) setViewLoaded(true); });
    return () => { active = false; sessionHydratedRef.current = false; };
  }, [messageApi, project.id, project.status, sessionKey]);

  const updateViewport = (next: Viewport) => {
    viewportRef.current = next;
    setViewport(next);
  };

  const preSource = report?.sources.find((source) => source.key === 'pre');
  const afterSource = report?.sources.find((source) => source.key === 'after');
  const compare = mode === 'compare';
  const lens = mode === 'lens';
  const primaryLayerForMode = (modeValue: ViewMode, swapped: boolean): ViewLayer => {
    if (modeValue === 'lens') return swapped ? 'pre' : 'after';
    return swapped ? 'after' : 'pre';
  };
  const currentLayer: ViewLayer = mode === 'single' ? layer : primaryLayerForMode(mode, swapLayers);
  const compareLayer: ViewLayer = currentLayer === 'pre' ? 'after' : 'pre';
  const lensLayer: ViewLayer = currentLayer === 'pre' ? 'after' : 'pre';

  useEffect(() => {
    if (!sessionHydratedRef.current) return;
    const settings: WorkspaceSettings = {
      version: 2,
      layer: currentLayer,
      mode,
      swapLayers,
      comparePosition,
      lensSize,
      lensOverlap,
      lensFixed,
      showGrid,
      showPits,
      overlayOpacity,
      sidebarOpen,
      reducedMotion,
    };
    const persist = () => {
      try {
        window.sessionStorage.setItem(sessionKey, JSON.stringify({version: 2, viewport: viewportRef.current, settings}));
      } catch {
        // Session storage is optional; a new tab can start at the overview.
      }
    };
    sessionPersistRef.current = persist;
    const timer = window.setTimeout(persist, 250);
    window.addEventListener('pagehide', persist);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', persist);
    };
  }, [comparePosition, currentLayer, lensFixed, lensOverlap, lensSize, mode, overlayOpacity, reducedMotion, sessionKey, showGrid, showPits, sidebarOpen, swapLayers, viewport]);

  useEffect(() => () => {
    sessionPersistRef.current?.();
    sessionPersistRef.current = null;
  }, [sessionKey]);

  if (!report || !preSource || !afterSource) return <>{holder}<div className="canvas-empty"><TranslatedText text={t.workbench.noRegData} /></div></>;

  const activeSource = currentLayer === 'after' ? afterSource : preSource;
  const activeRegistration = report.registrations.find((item) => item.source_key === currentLayer) ?? report.registrations[0];
  if (!activeRegistration) return <>{holder}<div className="canvas-empty"><TranslatedText text={t.workbench.noAvailableRegData} /></div></>;
  const pitDetection = mapping?.metrics?.pit_detection;
  const chainP95 = mapping?.coordinate_validation?.world_chain_pre_vs_after_px?.p95_px;
  const opticalP95 = mapping?.metrics?.lattice_matching?.optical_validation?.candidates?.find(
    (item) => item.degree === mapping?.metrics?.lattice_matching?.optical_validation?.selected_degree,
  )?.validation?.p95_px;
  const cornerMedian = activeRegistration.metric.corner_median_px;
  const artifact = report.validation_artifacts?.find((item) => item.includes('pre_after_overlay'));
  const pitArtifact = report.validation_artifacts?.find((item) => item.includes('after_burn_pits_overlay'));
  const regionArtifact = report.validation_artifacts?.find((item) => item.includes('lattice_fixed_regions'));
  const dispatchCanvasEvent = (name: string) => window.dispatchEvent(new Event(name));
  const chooseLayer = (choice: ViewLayer) => {
    spotRequestRef.current += 1;
    if (mode !== 'single') setMode('single');
    setLayer(choice);
    setSpotLoading(false);
    setSelectedSpot(null);
  };
  const chooseMode = (nextMode: ViewMode) => {
    spotRequestRef.current += 1;
    const nextLayer = nextMode === 'single' ? currentLayer : primaryLayerForMode(nextMode, swapLayers);
    setMode(nextMode);
    setLayer(nextLayer);
    setSpotLoading(false);
    setSelectedSpot(null);
  };
  const toggleComparisonLayers = () => {
    const next = !swapLayers;
    // The two persistent image layers exchange roles without nudging the view.
    setSwapLayers(next);
  };
  const handleSpotSelect = async (point: {x: number; y: number; layer: string}) => {
    if (!maldiAvailable) {
      messageApi.info(t.workbench.noCachedSbdSpots);
      return;
    }
    const requestId = spotRequestRef.current + 1;
    spotRequestRef.current = requestId;
    setSelectedSpot(null);
    setSpotLoading(true);
    try {
      const fieldQuery = selectedFieldKey ? `&field=${encodeURIComponent(selectedFieldKey)}` : '';
      const match = await apiFetch<NearestSpot>(
        `/projects/${project.id}/spots/nearest?x=${encodeURIComponent(point.x)}&y=${encodeURIComponent(point.y)}&layer=${encodeURIComponent(point.layer)}&detected_only=false&max_distance=45${fieldQuery}`,
      );
      if (requestId !== spotRequestRef.current) return;
      if (!match.found) {
        messageApi.info(t.workbench.noSpotNearClick(match.reason));
        return;
      }
      setSelectedSpot(match);
      if (Number.isFinite(match.pre_x) && Number.isFinite(match.pre_y)) {
        window.dispatchEvent(new CustomEvent('spatialbridge-focus-spot', {detail: {x: match.pre_x, y: match.pre_y}}));
      }
    } catch (error) {
      if (requestId !== spotRequestRef.current) return;
      messageApi.error(t.workbench.failedReadSpot(errorText(error, language)));
    } finally {
      if (requestId === spotRequestRef.current) setSpotLoading(false);
    }
  };
  const footprintWorld = pitDetection?.spot_size_world?.[0];
  const footprintPixels = pitDetection?.spot_size_pre_px?.[0];
  const reliableScale = maldiAvailable && mapping?.status === 'calibrated' &&
    Number.isFinite(footprintWorld) && Number(footprintWorld) > 0 &&
    Number.isFinite(footprintPixels) && Number(footprintPixels) > 0 &&
    Number.isFinite(pixelsPerImagePixel) && pixelsPerImagePixel > 0;
  const pixelsPerMicron = reliableScale
    ? Number(footprintPixels) * pixelsPerImagePixel / Number(footprintWorld)
    : 0;
  const readableDistances = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
  const scaleDistance = reliableScale
    ? readableDistances.find((distance) => distance * pixelsPerMicron >= 42 && distance * pixelsPerMicron <= 120)
      ?? readableDistances.reduce((closest, distance) => Math.abs(distance * pixelsPerMicron - 78) < Math.abs(closest * pixelsPerMicron - 78) ? distance : closest, 20)
    : 0;
  const scaleBarWidth = scaleDistance > 0 ? Math.max(24, Math.min(120, scaleDistance * pixelsPerMicron)) : 28;
  const scaleLabel = scaleDistance >= 1000 ? `${(scaleDistance / 1000).toFixed(scaleDistance % 1000 ? 1 : 0)} mm` : `${scaleDistance} μm`;
  const scaleText = reliableScale && scaleDistance > 0 ? `${scaleLabel} · ~${scaleBarWidth.toFixed(1)} px` : t.workbench.scaleUnavailable;
  const rasterText = mapping?.primary_raster == null ? 'Raster —' : `Raster ${mapping.primary_raster}`;
  const coordinateText = viewport.imageX == null || viewport.imageY == null
    ? t.workbench.coordEmpty
    : t.workbench.coordPrefix(Math.round(viewport.imageX).toLocaleString(), Math.round(viewport.imageY).toLocaleString());
  const projectLabel = projectName(project, language);
  const mappingSuccess = mapping?.status === 'calibrated';

  const handleGoHome = () => {
    spotRequestRef.current += 1;
    setSelectedSpot(null);
    setSpotLoading(false);
    onHome();
  };

  return (
    <TooltipProvider>
    {holder}
    <div className={`workspace-app redesigned-workspace${sidebarOpen ? '' : ' sidebar-collapsed'}${reducedMotion ? ' motion-reduced' : ''}`}>
      <AppHeader
        className="app-header--workbench"
        onHome={handleGoHome}
        projectTitle={projectLabel}
        projectTooltip={`${projectLabel} · ${project.id.slice(0, 8)}`}
        status={!mappingSuccess ? {
          label: mapping?.available ? t.workbench.pendingReview : t.workbench.imageReady,
          tone: 'warning',
        } : undefined}
        center={
          <div className="header-observation">
            <LayoutGroup id="observation-controls">
              <div className="observation-controls">
                <nav className="view-tabs mode-tabs" aria-label={t.workbench.viewMode} role="tablist">
                  {([
                    ['single', t.workbench.modeSingle, t.workbench.modeSingleHint],
                    ['compare', t.workbench.modeCompare, t.workbench.modeCompareHint],
                    ['lens', t.workbench.modeLens, t.workbench.modeLensHint],
                  ] as Array<[ViewMode, string, string]>).map(([value, label, hint]) => (
                    <Tooltip title={hint} key={value}>
                      <button type="button" role="tab" aria-selected={mode === value} className={mode === value ? 'is-active' : ''} onClick={() => chooseMode(value)}>
                        {mode === value && <motion.span className="tab-selection" layoutId="observation-mode-selection" transition={{duration: reducedMotion ? 0 : .18}} />}
                        <span className="tab-label"><TranslatedText text={label} /></span>
                      </button>
                    </Tooltip>
                  ))}
                </nav>
                <AnimatePresence initial={false} mode="popLayout">
                  <motion.div
                    className={`mode-operations mode-operations-${mode}`}
                    key={mode}
                    initial={{opacity: 0, y: -3}}
                    animate={{opacity: 1, y: 0}}
                    exit={{opacity: 0, y: 3}}
                    transition={{duration: reducedMotion ? 0 : .16}}
                  >
                    {mode === 'single' && (
                      <div className="mode-operations-panel mode-layer-switch" role="group" aria-label={t.workbench.singleLayerAria}>
                        {(['pre', 'after'] as ViewLayer[]).map((value) => (
                          <button type="button" className={`mode-layer-option${currentLayer === value ? ' is-active' : ''}`} aria-pressed={currentLayer === value} key={value} onClick={() => chooseLayer(value)}>
                            {currentLayer === value && <motion.span className="tab-selection" layoutId="single-layer-selection" transition={{duration: reducedMotion ? 0 : .18}} />}
                            <span className="tab-label"><TranslatedText text={value === 'pre' ? t.common.pre : t.common.after} /></span>
                          </button>
                        ))}
                      </div>
                    )}
                    {mode === 'compare' && (
                      <div className="mode-operations-panel" role="group" aria-label="compare-operations">
                        <div className="mode-role-pair" aria-label={t.workbench.compareLayerAria(currentLayer === 'pre' ? t.common.pre : t.common.after, compareLayer === 'pre' ? t.common.pre : t.common.after)}>
                          <span className="mode-role"><small><TranslatedText text={t.common.left} /></small><strong><TranslatedText text={currentLayer === 'pre' ? t.common.pre : t.common.after} /></strong></span>
                          <span className="mode-role-divider" aria-hidden="true">/</span>
                          <span className="mode-role"><small><TranslatedText text={t.common.right} /></small><strong><TranslatedText text={compareLayer === 'pre' ? t.common.pre : t.common.after} /></strong></span>
                        </div>
                        <Tooltip title={<TranslatedText text={t.workbench.swapLeftRight} />}>
                          <button type="button" className={`mode-action${swapLayers ? ' is-active' : ''}`} onClick={toggleComparisonLayers} aria-label={t.workbench.swapLeftRight}><SwapOutlined /><span><TranslatedText text={t.workbench.swapShort} /></span></button>
                        </Tooltip>
                        <Tooltip title={<TranslatedText text={t.workbench.centerDivider} />}>
                          <button type="button" className="mode-action" onClick={() => setComparePosition(50)} aria-label={t.workbench.centerDivider}><span aria-hidden="true">↔</span><span><TranslatedText text={t.workbench.centerShort} /></span></button>
                        </Tooltip>
                        <span className="mode-readout" aria-live="polite">{Math.round(comparePosition)}%</span>
                      </div>
                    )}
                    {mode === 'lens' && (
                      <div className="mode-operations-panel" role="group" aria-label="lens-operations">
                        <div className="mode-role-pair" aria-label={t.workbench.lensLayerAria(currentLayer === 'pre' ? t.common.pre : t.common.after, lensLayer === 'pre' ? t.common.pre : t.common.after)}>
                          <span className="mode-role"><small><TranslatedText text={t.common.outer} /></small><strong><TranslatedText text={currentLayer === 'pre' ? t.common.pre : t.common.after} /></strong></span>
                          <span className="mode-role-divider" aria-hidden="true">/</span>
                          <span className="mode-role"><small><TranslatedText text={t.common.inner} /></small><strong><TranslatedText text={lensLayer === 'pre' ? t.common.pre : t.common.after} /></strong></span>
                        </div>
                        <Tooltip title={<TranslatedText text={t.workbench.swapInsideOutside} />}>
                          <button type="button" className={`mode-action${swapLayers ? ' is-active' : ''}`} onClick={toggleComparisonLayers} aria-label={t.workbench.swapInsideOutside}><SwapOutlined /><span><TranslatedText text={t.workbench.swapShort} /></span></button>
                        </Tooltip>
                      </div>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </LayoutGroup>
          </div>
        }
        actions={
          <>
            <Button type="text" icon={<FileSearchOutlined />} onClick={() => setSpectraOpen(true)}>{language === 'zh' ? '光谱数据' : 'Spectra'}</Button>
            <Tooltip title={<TranslatedText text={t.workbench.reportTitle} />}>
              <Button type="text" icon={<FileSearchOutlined />} onClick={() => setReportOpen(true)}><TranslatedText text={t.workbench.reportBtn} /></Button>
            </Tooltip>
            <Tooltip title={<TranslatedText text={maldiAvailable ? t.workbench.exportCsvTooltip : t.workbench.exportCsvNoDataTooltip} />}>
              <Button type="text" icon={<DownloadOutlined />} disabled={!maldiAvailable} href={maldiAvailable ? `${apiUrl(`/projects/${project.id}/burn-pits.csv`)}${selectedFieldKey ? `?field=${encodeURIComponent(selectedFieldKey)}` : ''}` : undefined} target="_blank"><TranslatedText text={t.workbench.exportCsvBtn} /></Button>
            </Tooltip>
          </>
        }
        mobileActions={
          <Dropdown
            className="mobile-actions"
            menu={{items: [
              {key: 'spectra', label: language === 'zh' ? '光谱数据' : 'Spectra'},
              {key: 'report', label: t.workbench.viewReportAction},
              {key: 'export', label: t.workbench.exportCsvAction, disabled: !maldiAvailable},
              {key: 'lang', label: language === 'zh' ? 'English (EN)' : '中文版 (ZH)'},
              {key: 'home', label: t.common.backHome},
            ], onClick: ({key}) => {
              if (key === 'spectra') setSpectraOpen(true);
              if (key === 'report') setReportOpen(true);
              if (key === 'export' && maldiAvailable) window.open(`${apiUrl(`/projects/${project.id}/burn-pits.csv`)}${selectedFieldKey ? `?field=${encodeURIComponent(selectedFieldKey)}` : ''}`, '_blank');
              if (key === 'lang') toggleLanguage();
              if (key === 'home') handleGoHome();
            }}}
          >
            <Button size="small" aria-label={t.common.moreActions} icon={<MoreOutlined />} />
          </Dropdown>
        }
      />

      <Drawer title={language === 'zh' ? '光谱数据' : 'Spectral data'} open={spectraOpen} onClose={() => setSpectraOpen(false)} width={760} destroyOnClose>
        {spectraOpen && (
          <SpectraPanel
            key={project.id}
            projectId={project.id}
            initialIons={ionData}
            activeChannelIndex={ionConfig.channelIndex}
            canOverlay={maldiAvailable}
            onApplyIonHeatmap={handleApplyIonHeatmap}
            onSourceReady={(available) => {
              setSpectraAvailable(available);
              if (available) setSpectraVersion((v) => v + 1);
            }}
          />
        )}
      </Drawer>

      <div className="workspace-body">
        <aside className={`control-sidebar${sidebarOpen ? '' : ' is-hidden'}`} aria-label={t.workbench.sidebarTitle}>
          <div className="sidebar-scroll">
            <div className="sidebar-heading">
              <h2><TranslatedText text={t.workbench.sidebarTitle} /></h2>
              <Tooltip title={<TranslatedText text={t.workbench.collapseSidebar} />}><button type="button" className="icon-button" onClick={() => setSidebarOpen(false)} aria-label={t.workbench.collapseSidebar}><MenuFoldOutlined /></button></Tooltip>
            </div>
            <section className="control-section project-summary">
              <div className="section-heading"><span><TranslatedText text={t.workbench.projectInfo} /></span></div>
              <div className="summary-row"><span><TranslatedText text={t.workbench.projectName} /></span><strong title={projectLabel}><TranslatedText text={projectLabel} /></strong></div>
              {!mappingSuccess && <div className="summary-row"><span><TranslatedText text={t.workbench.regStatus} /></span><strong className="summary-muted"><TranslatedText text={mapping?.available ? t.workbench.pendingReview : report?.maldi_data?.available ? t.workbench.sbdReadNotMapped : t.workbench.noMassSpecData} /></strong></div>}
              <div className="summary-row"><span><TranslatedText text={t.workbench.sbdSpots} /></span><strong>{report?.maldi_data?.spot_count?.toLocaleString() ?? '—'}</strong></div>
              <div className="summary-row"><span><TranslatedText text={t.workbench.mappedSpots} /></span><strong>{mapping?.mapped_spot_count?.toLocaleString() ?? '—'}</strong></div>
            </section>
            <AnimatePresence initial={false} mode="wait">
              {mode === 'lens' && (
                <motion.section
                  className="control-section mode-settings"
                  key="lens-settings"
                  initial={{opacity: 0, height: 0, y: -4}}
                  animate={{opacity: 1, height: 'auto', y: 0}}
                  exit={{opacity: 0, height: 0, y: -4}}
                  transition={{duration: reducedMotion ? 0 : .18}}
                >
                  <div className="section-heading"><span><TranslatedText text={t.workbench.lensSettings} /></span><span className="section-meta"><TranslatedText text={t.workbench.currentMode} /></span></div>
                  <div className="parameter-block lens-setting-block">
                    <div className="parameter-label"><span><TranslatedText text={t.workbench.lensSize} /></span><span className="parameter-value">{lensSize} px</span></div>
                    <input className="sidebar-range" aria-label={t.workbench.lensSize} type="range" min="150" max="340" step="10" value={lensSize} onChange={(event) => setLensSize(Number(event.target.value))} />
                  </div>
                  <div className="parameter-block lens-setting-block">
                    <div className="parameter-label"><span><TranslatedText text={t.workbench.lensOverlap} /></span><span className="parameter-value">{lensOverlap}%</span></div>
                    <input className="sidebar-range" aria-label={t.workbench.lensOverlap} type="range" min="0" max="100" step="5" value={lensOverlap} onChange={(event) => setLensOverlap(Number(event.target.value))} />
                  </div>
                  <div className="switch-row"><span><AimOutlined /> <TranslatedText text={t.workbench.lockLens} /></span><Switch size="small" checked={lensFixed} onChange={setLensFixed} /></div>
                </motion.section>
              )}
            </AnimatePresence>

            <section className="control-section">
              <div className="section-heading"><span><TranslatedText text={t.workbench.layerOverlay} /></span></div>
              <div className="switch-row"><span><AppstoreOutlined /> <TranslatedText text={t.workbench.samplingGrid} /></span><Switch size="small" checked={showGrid} onChange={setShowGrid} /></div>
              <div className="switch-row"><span><AimOutlined /> <TranslatedText text={t.workbench.burnPits} /> <em>{autoPitTotal.toLocaleString()}</em></span><Switch size="small" checked={showPits} onChange={setShowPits} disabled={!maldiAvailable} /></div>
              <div className="parameter-block opacity-block"><div className="parameter-label"><span><TranslatedText text={t.workbench.layerOpacity} /></span><span className="parameter-value">{overlayOpacity}%</span></div><Slider min={0} max={100} value={overlayOpacity} onChange={setOverlayOpacity} tooltip={{formatter: (value) => `${value}%`}} /></div>
              {!maldiAvailable && <div className="sidebar-empty-note"><TranslatedText text={report?.maldi_data?.available
                ? t.workbench.sbdNotMappedWarning(mapping?.reason)
                : t.workbench.noSbdWarning} /></div>}
            </section>

            <section className="control-section">
              <div className="section-heading">
                <span className="section-heading-actions">
                  <TranslatedText text={t.workbench.ionHeatmapTitle} />
                  <Badge variant="secondary" className="text-[10px] px-1.5 py-0 leading-4">{t.workbench.ionHeatmapBadge}</Badge>
                </span>
                <Switch
                  size="small"
                  aria-label={t.workbench.ionHeatmapToggle}
                  checked={showIonHeatmap}
                  disabled={!ionBuilt || !maldiAvailable}
                  onChange={setShowIonHeatmap}
                />
              </div>
              {!maldiAvailable ? (
                <div className="sidebar-empty-note"><TranslatedText text={t.workbench.ionHeatmapNeedMapping} /></div>
              ) : spectraAvailable === false ? (
                <>
                  <div className="sidebar-empty-note"><TranslatedText text={t.workbench.ionHeatmapNeedFullSbd} /></div>
                  <Button size="small" style={{marginTop: 8}} onClick={() => setSpectraOpen(true)}>
                    <TranslatedText text={t.workbench.ionHeatmapLinkSbd} />
                  </Button>
                </>
              ) : (
                <SpotlightCard theme="light" spotlightColor="rgba(45, 106, 91, 0.12)" className="ion-spotlight-card">
                  <div className="flex flex-col gap-2">
                    <ShadcnButton
                      size="xs"
                      variant={spectrumDockOpen ? 'default' : 'outline'}
                      className="w-full justify-center"
                      onClick={() => setSpectrumDockOpen((v) => !v)}
                    >
                      <Activity data-icon="inline-start" />
                      <TranslatedText text={spectrumDockOpen ? t.workbench.spectrumDockClose : t.workbench.spectrumDockOpen} />
                    </ShadcnButton>

                    <div className="ion-quick-form" style={{marginTop: 0}}>
                      <ToggleGroup
                        type="single"
                        size="xs"
                        variant="outline"
                        className="w-full"
                        value={quickInputMode}
                        onValueChange={(val) => {
                          if (val) setQuickInputMode(val as 'peak' | 'range');
                        }}
                      >
                        <ToggleGroupItem value="peak" className="flex-1">
                          <Crosshair data-icon="inline-start" />
                          {language === 'zh' ? '单峰' : 'Peak'}
                        </ToggleGroupItem>
                        <ToggleGroupItem value="range" className="flex-1">
                          <ScanLine data-icon="inline-start" />
                          {language === 'zh' ? '区间' : 'Range'}
                        </ToggleGroupItem>
                      </ToggleGroup>

                      {quickInputMode === 'peak' ? (
                        <div className="flex flex-col gap-1.5">
                          <Input
                            size="small"
                            aria-label="m/z"
                            placeholder="m/z (e.g. 726.5025)"
                            value={quickMz}
                            disabled={ionLoading}
                            onChange={(event) => setQuickMz(event.target.value)}
                            onPressEnter={() => void generateQuickIonHeatmap()}
                          />
                          <div className="ion-quick-tol">
                            <ScrubField
                              className="sb-scrub-chip"
                              label={language === 'zh' ? '容差' : 'Tol'}
                              suffix={quickUnit}
                              size="sm"
                              value={quickTolerance}
                              min={0}
                              max={quickUnit === 'ppm' ? 500 : 10}
                              step={quickUnit === 'ppm' ? 1 : 0.005}
                              accent="#2d6a5b"
                              chipColor="#edf5f1"
                              disabled={ionLoading}
                              onChange={setQuickTolerance}
                              onCommit={setQuickTolerance}
                            />
                            <Select
                              size="small"
                              aria-label={language === 'zh' ? '单位' : 'Unit'}
                              value={quickUnit}
                              disabled={ionLoading}
                              onChange={setQuickUnit}
                              options={[{value: 'ppm', label: 'ppm'}, {value: 'Da', label: 'Da'}]}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="ion-quick-row">
                          <Input
                            size="small"
                            aria-label={language === 'zh' ? '起始 m/z' : 'Min m/z'}
                            placeholder={language === 'zh' ? '起始' : 'Min'}
                            value={quickRangeMin}
                            disabled={ionLoading}
                            onChange={(event) => setQuickRangeMin(event.target.value)}
                            onPressEnter={() => void generateQuickIonHeatmap()}
                          />
                          <span style={{fontSize: 11, color: '#6b7d76'}}>–</span>
                          <Input
                            size="small"
                            aria-label={language === 'zh' ? '结束 m/z' : 'Max m/z'}
                            placeholder={language === 'zh' ? '结束' : 'Max'}
                            value={quickRangeMax}
                            disabled={ionLoading}
                            onChange={(event) => setQuickRangeMax(event.target.value)}
                            onPressEnter={() => void generateQuickIonHeatmap()}
                          />
                        </div>
                      )}

                      <Button size="small" type="primary" icon={<HeatMapOutlined />} loading={ionLoading} onClick={() => void generateQuickIonHeatmap()}>
                        <TranslatedText text={ionLoading ? t.workbench.ionHeatmapGenerating : t.workbench.ionHeatmapGenerate} />
                      </Button>
                    </div>

                    {ionData && ionBuilt && activeIonChannel && (
                      <>
                        {ionData.channels.length > 1 ? (
                          <div className="ion-control-item">
                            <span><TranslatedText text={t.workbench.ionHeatmapChannel} /></span>
                            <Select
                              size="small"
                              aria-label={t.workbench.ionHeatmapChannel}
                              value={ionConfig.channelIndex}
                              onChange={(channelIndex) => setIonConfig((prev) => ({...prev, channelIndex}))}
                              options={ionData.channels.map((channel, index) => ({
                                value: index,
                                label: `${index + 1}: m/z ${channel.mz} (±${channel.tolerance} ${channel.unit})`,
                              }))}
                            />
                          </div>
                        ) : (
                          <div className="ion-active-pill" style={{marginTop: 0}}>
                            <strong>m/z {activeIonChannel.mz} ± {activeIonChannel.tolerance} {activeIonChannel.unit}</strong>
                            <span>{ionData.aggregation} · {activeIonChannel.bin_count} bins{ionData.normalization ? ` · ${ionData.normalization}` : ''}</span>
                          </div>
                        )}
                        <div className="ion-colorbar-wrap" style={{marginTop: 2}}>
                          <div className="ion-colorbar" style={{background: colormapGradientCss(ionConfig.colormap)}} />
                          <div className="ion-colorbar-labels">
                            <span>0</span>
                            <span>{formatIntensity(ionBuilt.stats.vmax)}</span>
                          </div>
                          <div className="ion-colorbar-meta">
                            <span><TranslatedText text={t.workbench.ionHeatmapNonZero(ionBuilt.stats.nonZeroCount.toLocaleString(), ionBuilt.stats.totalCount.toLocaleString())} /></span>
                            <span><TranslatedText text={t.workbench.ionHeatmapMaxNote(formatIntensity(ionBuilt.stats.max))} /></span>
                          </div>
                        </div>
                        {showIonHeatmap && (
                          <div className="parameter-block opacity-block" style={{marginTop: 2}}>
                            <div className="parameter-label"><span><TranslatedText text={t.workbench.heatmapOpacity} /></span><span className="parameter-value">{heatmapOpacity}%</span></div>
                            <Slider min={0} max={100} value={heatmapOpacity} onChange={setHeatmapOpacity} tooltip={{formatter: (value) => `${value}%`}} />
                          </div>
                        )}
                        <div className="ion-controls-grid" style={{marginTop: 2}}>
                          <div className="ion-control-item">
                            <span><TranslatedText text={t.workbench.ionHeatmapColormap} /></span>
                            <Select
                              size="small"
                              aria-label={t.workbench.ionHeatmapColormap}
                              value={ionConfig.colormap}
                              onChange={(colormap: ColormapId) => setIonConfig((prev) => ({...prev, colormap}))}
                              options={COLORMAP_IDS.map((id) => ({
                                value: id,
                                label: id === 'grayscale' ? (language === 'zh' ? '灰度' : 'Grayscale') : id[0].toUpperCase() + id.slice(1),
                              }))}
                            />
                          </div>
                          <div className="ion-control-item">
                            <span><TranslatedText text={t.workbench.ionHeatmapScale} /></span>
                            <Select
                              size="small"
                              aria-label={t.workbench.ionHeatmapScale}
                              value={ionConfig.scaleMode}
                              onChange={(scaleMode: ScaleMode) => setIonConfig((prev) => ({...prev, scaleMode}))}
                              options={[
                                {value: 'p99', label: t.workbench.ionHeatmapScaleP99},
                                {value: 'linear', label: t.workbench.ionHeatmapScaleLinear},
                                {value: 'log', label: t.workbench.ionHeatmapScaleLog},
                              ]}
                            />
                          </div>
                        </div>
                        <div className="switch-row">
                          <span><TranslatedText text={t.workbench.ionHeatmapHideZeros} /></span>
                          <Switch size="small" checked={ionConfig.hideZeros} onChange={(hideZeros) => setIonConfig((prev) => ({...prev, hideZeros}))} />
                        </div>
                      </>
                    )}
                    {ionError && <Alert type="error" showIcon message={ionError} />}
                    <div className="ion-section-actions" style={{marginTop: 0}}>
                      <Button size="small" type="link" onClick={() => setSpectraOpen(true)}>
                        <TranslatedText text={t.workbench.ionHeatmapOpenSpectra} />
                      </Button>
                    </div>
                  </div>
                </SpotlightCard>
              )}
            </section>

            <Collapse className="sidebar-collapse" ghost items={[{
              key: 'details',
              label: <span><SlidersOutlined /> <TranslatedText text={t.workbench.regParamsTitle} /></span>,
              children: <div className="sidebar-detail-list">
                <div><span><TranslatedText text={t.workbench.currentLayer} /></span><strong>{activeSource.label}</strong></div>
                <div><span><TranslatedText text={t.workbench.regMethod} /></span><strong><TranslatedText text={methodLabel(activeRegistration.method, language)} /></strong></div>
                <div><span><TranslatedText text={t.workbench.coordModel} /></span><strong>{mapping?.coordinate_model ? `degree ${mapping.coordinate_model.degree}` : '—'}</strong></div>
                <div><span><TranslatedText text={t.workbench.calibrationVer} /></span><strong>{mapping?.calibration_version ?? '—'}</strong></div>
              </div>,
            }]} />
            <div className="sidebar-footer">
              <div><span><TranslatedText text={t.workbench.reduceMotion} /></span><Switch size="small" checked={reducedMotion} onChange={setReducedMotion} /></div>
            </div>
          </div>
        </aside>

        {!sidebarOpen && <Tooltip title={<TranslatedText text={t.workbench.expandSidebar} />}><button type="button" className="sidebar-reopen" onClick={() => setSidebarOpen(true)} aria-label={t.workbench.expandSidebar}><MenuUnfoldOutlined /></button></Tooltip>}

        <main className="workspace-main">
          {viewLoaded ? (
            <div className="canvas-shell">
              <CanvasViewer
                key={project.id}
                projectId={project.id}
                report={report}
                layer={currentLayer}
                onViewport={updateViewport}
                onImageScale={setPixelsPerImagePixel}
                initialViewport={viewerInitial}
                manualPoints={manualPoints}
                onSpotSelect={handleSpotSelect}
                gridPoints={gridPoints}
                gridSampled={gridSampled}
                selectedSpot={selectedSpot}
                showGrid={showGrid}
                showPits={showPits}
                overlayOpacity={overlayOpacity}
                heatmapColors={canvasHeatmapColors}
                showHeatmap={canvasShowHeatmap}
                heatmapOpacity={heatmapOpacity}
                compare={compare}
                comparePosition={comparePosition}
                onComparePosition={setComparePosition}
                compareSwap={swapLayers}
                lens={lens}
                lensSize={lensSize}
                lensOverlap={lensOverlap}
                lensFixed={lensFixed}
                lensSwap={swapLayers}
                reducedMotion={reducedMotion}
              />
              <motion.div className="canvas-toolbar" role="toolbar" aria-label="canvas-toolbar">
                <GlassSurface
                  width="max-content"
                  height="auto"
                  borderRadius={24}
                  borderWidth={0.07}
                  brightness={50}
                  opacity={0.93}
                  blur={11}
                  displace={0.5}
                  backgroundOpacity={0.1}
                  saturation={1}
                  distortionScale={-180}
                  redOffset={0}
                  greenOffset={10}
                  blueOffset={20}
                  refraction={true}
                  className="canvas-toolbar-glass"
                >
                  <ToolButton icon={<ZoomInOutlined />} label={t.workbench.zoomIn} onClick={() => dispatchCanvasEvent('spatialbridge-zoom-in')} shortcut="+" />
                  <ToolButton icon={<ZoomOutOutlined />} label={t.workbench.zoomOut} onClick={() => dispatchCanvasEvent('spatialbridge-zoom-out')} shortcut="−" />
                  <ToolButton icon={<CompressOutlined />} label={t.workbench.fit} onClick={() => dispatchCanvasEvent('spatialbridge-fit')} shortcut="H" />
                  <ToolButton icon={<AimOutlined />} label={selectedSpot ? t.workbench.focusSpot : t.workbench.locateArea} onClick={() => dispatchCanvasEvent('spatialbridge-locate')} shortcut="L" />
                </GlassSurface>
              </motion.div>
              {((showPits && maldiAvailable) || (showGrid && gridPoints.length > 0)) && <div className="canvas-legend">
                <GlassSurface
                  width="max-content"
                  height="auto"
                  borderRadius={12}
                  borderWidth={0.07}
                  brightness={50}
                  opacity={0.93}
                  blur={11}
                  displace={0.5}
                  backgroundOpacity={0.12}
                  saturation={1}
                  distortionScale={-120}
                  className="canvas-legend-glass"
                >
                  {showPits && maldiAvailable && <span className="legend-item"><i className="legend-line legend-confirmed" /><TranslatedText text={t.workbench.legendDetected} /></span>}
                  {showGrid && gridPoints.length > 0 && <span className="legend-item"><i className="legend-line legend-candidate" /><TranslatedText text={t.workbench.legendGrid} /></span>}
                </GlassSurface>
              </div>}
              <div className="canvas-statusbar">
                <span className="scale-readout">{reliableScale && scaleDistance > 0 && <i className="scale-line" style={{width: `${scaleBarWidth}px`}} />}<TranslatedText text={scaleText} /></span>
                <span><TranslatedText text={coordinateText} /></span>
                <span><TranslatedText text={t.workbench.zoomPrefix(viewport.zoom == null ? '—' : viewport.zoom.toFixed(2))} /></span>
                <span><TranslatedText text={rasterText} /> · <TranslatedText text={t.workbench.totalSpots(mapping?.mapped_spot_count?.toLocaleString() ?? '—')} /> · <TranslatedText text={t.workbench.coordConsistency(Number.isFinite(chainP95) ? `${chainP95!.toFixed(3)} px` : '—')} /></span>
              </div>
            </div>
          ) : (
            <div className="canvas-empty"><div className="loading-stack"><Spin /><span><TranslatedText text={t.workbench.loadingView} /></span></div></div>
          )}
          {maldiAvailable && spectraAvailable !== false && (
            <SpectrumDock
              projectId={project.id}
              open={spectrumDockOpen}
              onToggleOpen={setSpectrumDockOpen}
              canOverlay={maldiAvailable}
              ionData={ionData}
              activeChannelIndex={ionConfig.channelIndex}
              ionLoading={ionLoading}
              tolerance={quickTolerance}
              unit={quickUnit}
              aggregation={quickAggregation}
              onToleranceChange={setQuickTolerance}
              onUnitChange={setQuickUnit}
              onAggregationChange={setQuickAggregation}
              onExtractTargets={(targets, append) => void extractIonTargets(targets, append)}
              onOpenAdvanced={() => setSpectraOpen(true)}
            />
          )}
        </main>
      </div>

      <Drawer
        className="spot-drawer"
        placement="right"
        width={360}
        open={Boolean(spotLoading || selectedSpot)}
        mask={false}
        closable={false}
        onClose={() => {spotRequestRef.current += 1; setSelectedSpot(null); setSpotLoading(false);}}
        title={<div className="drawer-title"><div><strong><TranslatedText text={t.workbench.spotDetails} /></strong></div><button type="button" className="icon-button" onClick={() => {spotRequestRef.current += 1; setSelectedSpot(null); setSpotLoading(false);}} aria-label={t.workbench.closeSpotDetails}><CloseOutlined /></button></div>}
      >
        {spotLoading ? <motion.div className="drawer-loading" initial={{opacity: 0}} animate={{opacity: 1}} transition={{duration: reducedMotion ? 0 : .18}}><Spin /><span><TranslatedText text={t.workbench.loadingSbdData} /></span></motion.div> : selectedSpot && (
          <motion.div className="spot-inspector" initial={{opacity: 0, x: 12}} animate={{opacity: 1, x: 0}} transition={{duration: reducedMotion ? 0 : .2}}>
            <div className="spot-hero"><span className="spot-id">SPOT #{selectedSpot.spot_id}</span><strong>{spotNumber(selectedSpot.value, 3)}</strong></div>
            <SpotSpectrum
              key={`${project.id}:${selectedSpot.spot_id}`}
              projectId={project.id}
              spotId={selectedSpot.spot_id}
              canOverlay={maldiAvailable}
              onMapPeak={(mz) => void extractIonTargets([{mz: Number(mz.toFixed(6)), tolerance: quickTolerance, unit: quickUnit}], false)}
              onOpenData={() => setSpectraOpen(true)}
            />
            {showIonHeatmap && ionBuilt && activeIonChannel && (
              <div className="inspector-section">
                <div className="inspector-label"><TranslatedText text={t.workbench.ionHeatmapSpotValue} /></div>
                <Typography.Paragraph type="secondary"><TranslatedText text={t.workbench.ionHeatmapSpotDesc} /></Typography.Paragraph>
                {selectedSpot.raster === (mapping?.primary_raster ?? 0) && ionBuilt.values.has(selectedSpot.spot_id) ? (
                  <div className="inspector-value is-selected">
                    <span>m/z {activeIonChannel.mz} (±{activeIonChannel.tolerance} {activeIonChannel.unit})</span>
                    <strong>
                      {ionBuilt.colors.has(selectedSpot.spot_id) && (
                        <span aria-hidden="true" style={{display: 'inline-block', width: 14, height: 14, background: ionBuilt.colors.get(selectedSpot.spot_id), border: '1px solid currentColor', marginRight: 8, verticalAlign: 'middle'}} />
                      )}
                      {spotNumber(ionBuilt.values.get(selectedSpot.spot_id) ?? 0, 3)}
                    </strong>
                  </div>
                ) : (
                  <Typography.Text type="secondary"><TranslatedText text={t.workbench.ionHeatmapNoSpotValue} /></Typography.Text>
                )}
              </div>
            )}
            <div className="inspector-section"><div className="inspector-label"><TranslatedText text={t.workbench.normValues} /></div>{selectedSpot.normalizations?.length ? selectedSpot.normalizations.map((value) => <div className={`inspector-value${value.key === (selectedSpot.field_key ?? selectedFieldKey) ? ' is-selected' : ''}`} key={value.key}><span>{value.label}</span><strong>{spotNumber(value.value, 3)}</strong></div>) : <Typography.Text type="secondary"><TranslatedText text={t.workbench.noNormValues} /></Typography.Text>}</div>
            <div className="inspector-section"><div className="inspector-label"><TranslatedText text={t.workbench.spatialCoordInfo} /></div><Descriptions column={1} size="small">
              <Descriptions.Item label={<TranslatedText text={t.workbench.rasterLabel} />}>{selectedSpot.raster}</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.gridCoord} />}>({spotNumber(selectedSpot.pre_x, 1)}, {spotNumber(selectedSpot.pre_y, 1)})</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.afterCoord} />}>({spotNumber(selectedSpot.after_x, 1)}, {spotNumber(selectedSpot.after_y, 1)})</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.originalCoord} />}>({spotNumber(selectedSpot.original_x, 0)}, {spotNumber(selectedSpot.original_y, 0)})</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.worldCoord} />}>({spotNumber(selectedSpot.world_x, 3)}, {spotNumber(selectedSpot.world_y, 3)})</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.regOffset} />}>{spotNumber(selectedSpot.distance_px, 2)} px</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.pitConfidence} />}>{spotNumber(selectedSpot.pit_score, 3)}</Descriptions.Item>
              <Descriptions.Item label={<TranslatedText text={t.workbench.calibrationVer} />}>{selectedSpot.calibration_version ?? '—'}</Descriptions.Item>
            </Descriptions></div>
          </motion.div>
        )}
      </Drawer>

      <Drawer
        className="report-drawer"
        placement="right"
        width={520}
        open={reportOpen}
        mask={false}
        onClose={() => setReportOpen(false)}
        title={<div className="drawer-title"><div><strong><TranslatedText text={t.workbench.reportTitle} /></strong></div><button type="button" className="icon-button" onClick={() => setReportOpen(false)} aria-label={t.workbench.closeReport}><CloseOutlined /></button></div>}
      >
        <motion.div className="report-drawer-content" initial={{opacity: 0, x: 12}} animate={{opacity: 1, x: 0}} transition={{duration: reducedMotion ? 0 : .2}}>
        <div className="report-summary">
          <div className={`report-summary-icon${mappingSuccess ? ' is-success' : ' is-warning'}`}>{mappingSuccess ? <CheckCircleFilled /> : <SettingOutlined />}</div>
          <div>{!mappingSuccess && <strong><TranslatedText text={t.workbench.suggestReview} /></strong>}<span><TranslatedText text={qualityLabel(mapping?.quality, language)} /></span></div>
        </div>
        <div className="report-metrics"><div><strong>{mapping?.mapped_spot_count?.toLocaleString() ?? '—'}</strong><span><TranslatedText text={t.workbench.mappedSpotsMetric} /></span></div><div><strong>{autoPitTotal.toLocaleString()}</strong><span><TranslatedText text={t.workbench.confirmedPitsMetric} /></span></div><div><strong>{Number.isFinite(opticalP95) ? `${opticalP95!.toFixed(2)} px` : '—'}</strong><span><TranslatedText text={t.workbench.opticalP95} /></span></div></div>
        <Collapse className="report-collapse" ghost items={[
          {key: 'data', label: t.workbench.regParamsTab, children: <div className="report-detail-grid">
            <div><span><TranslatedText text={t.workbench.preImage} /></span><strong>{preSource.label || preSource.path || '—'}</strong></div>
            <div><span><TranslatedText text={t.workbench.afterImage} /></span><strong>{afterSource.label || afterSource.path || '—'}</strong></div>
            <div><span><TranslatedText text={t.workbench.regAlgorithm} /></span><strong><TranslatedText text={methodLabel(activeRegistration.method, language)} /></strong></div>
            <div><span><TranslatedText text={t.workbench.coordModel} /></span><strong>{mapping?.coordinate_model ? `normalized_polynomial · degree ${mapping.coordinate_model.degree}` : '—'}</strong></div>
            <div><span><TranslatedText text={t.workbench.calibrationVer} /></span><strong>{mapping?.calibration_version ?? '—'}</strong></div>
            <div><span><TranslatedText text={t.workbench.primaryRasterSpot(mapping?.primary_raster ?? '—', mapping?.mapped_spot_count?.toLocaleString() ?? '—')} /></span></div>
            <div><span><TranslatedText text={t.workbench.coordConsistency(Number.isFinite(chainP95) ? `${chainP95!.toFixed(3)} px · world→pre/after` : '—')} /></span></div>
            <div><span><TranslatedText text={t.workbench.cornerMedian(typeof cornerMedian === 'number' && Number.isFinite(cornerMedian) ? cornerMedian.toFixed(2) : '—')} /></span></div>
          </div>},
          {key: 'validation', label: t.workbench.validationTab, children: <div className="report-previews">
            {artifact && <figure><img src={apiUrl(`/projects/${project.id}/validation/${artifact.replace(/^validation\//, '')}`)} alt={t.workbench.preAfterOverlay} /><figcaption><TranslatedText text={t.workbench.preAfterOverlayCaption} /></figcaption></figure>}
            {pitArtifact && <figure><img src={apiUrl(`/projects/${project.id}/validation/${pitArtifact.replace(/^validation\//, '')}`)} alt={t.workbench.pitDetection} /><figcaption><TranslatedText text={t.workbench.pitDetectionCaption(autoPitTotal.toLocaleString())} /></figcaption></figure>}
            {regionArtifact && <figure><img src={apiUrl(`/projects/${project.id}/validation/${regionArtifact.replace(/^validation\//, '')}`)} alt={t.workbench.regionValidation} /><figcaption><TranslatedText text={t.workbench.regionValidationCaption} /></figcaption></figure>}
            {!artifact && !pitArtifact && !regionArtifact && <Typography.Text type="secondary"><TranslatedText text={t.workbench.noValidationPreview} /></Typography.Text>}
          </div>},
          {key: 'limitations', label: t.workbench.limitationsTab, children: <ul className="report-limitations">{report.limitations.map((item) => <li key={item}><TranslatedText text={limitationLabel(item, language)} /></li>)}</ul>},
        ]} />
        </motion.div>
      </Drawer>
    </div>
    </TooltipProvider>
  );
}
