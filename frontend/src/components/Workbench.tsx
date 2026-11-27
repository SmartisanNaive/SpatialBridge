import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, LayoutGroup, motion} from 'motion/react';
import {
  Alert,
  Button,
  Collapse,
  Descriptions,
  Dropdown,
  Input,
  Segmented,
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
  CloseOutlined,
  CompressOutlined,
  DownloadOutlined,
  HeatMapOutlined,
  LineChartOutlined,
  MoreOutlined,
  SlidersOutlined,
  SwapOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import {
  Crosshair,
  FileCheck2,
  Flame,
  Layers,
  LineChart,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  RotateCcw,
  Settings2,
  TableProperties,
} from 'lucide-react';
import {projectName, selectInitialViewport} from '../flow';
import {AppHeader} from './AppHeader';
import GlassSurface from './GlassSurface';
import './Workbench.css';
import type {
  ActivityTab,
  BottomPanelTab,
  GridPoint,
  HeatmapColors,
  ManualPoint,
  NearestSpot,
  Project,
  SavedViewResponse,
  SpotOverlayResponse,
  ViewLayer,
  ViewMode,
  Viewport,
  WorkspaceSettings,
} from '../types';
import {apiUrl, apiFetch, errorText} from '../api';
import {
  spotNumber,
  manualPointsFromView,
  methodLabel,
} from '../utils';
import {TranslatedText, useI18n} from '../i18n';
import {CanvasViewer} from './CanvasViewer';
import {SpectraPanel} from './SpectraPanel';
import {SpectrumDock, type IonTargetSpec} from './SpectrumDock';
import {SpotSpectrum} from './SpotSpectrum';
import {SpotIntensityEditor} from './SpotIntensityEditor';
import {WorkbenchReportView} from './WorkbenchReportView';
import ScrubField from './ScrubField';
import {
  buildIonHeatmapColors,
  buildIntensityHeatmapColors,
  COLORMAP_IDS,
  colormapGradientCss,
  formatIntensity,
  type ColormapId,
  type IonExtractionResult,
  type IonHeatmapConfig,
  type ScaleMode,
} from '../ionHeatmap';
import {formatMz, rangeToIonTarget} from '../spectrumUtils';
import {upwardRowOffsetSign} from '../registrationAdjustment';

type FieldIntensities = {spot_ids: number[]; rasters: number[]; intensities: number[]; has_overrides: boolean};
type SavedIntensity = {spot_id: number; value: number | null; original_value: number | null; manual_value: boolean};

const EMPTY_HEATMAP_COLORS: HeatmapColors = new Map();
const DEFAULT_SIDEBAR_WIDTH = 296;
const DEFAULT_INSPECTOR_WIDTH = 352;
const DEFAULT_BOTTOM_HEIGHT = 304;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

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

export function Workbench({project, onHome, onProjectChange}: {project: Project; onHome: () => void; onProjectChange: (project: Project) => void}) {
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

  // VS Code-style Workbench Shell state
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 900);
  const [activityTab, setActivityTab] = useState<ActivityTab>('layers');
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [bottomOpen, setBottomOpen] = useState(false);
  const [bottomTab, setBottomTab] = useState<BottomPanelTab>('picker');
  const [bottomHeight, setBottomHeight] = useState(DEFAULT_BOTTOM_HEIGHT);
  const [bottomMaximized, setBottomMaximized] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState(DEFAULT_INSPECTOR_WIDTH);
  const [resizingTarget, setResizingTarget] = useState<'sidebar' | 'inspector' | 'bottom' | null>(null);
  const zenSnapshotRef = useRef<{sidebarOpen: boolean; bottomOpen: boolean; inspectorOpen: boolean} | null>(null);

  const [showGrid, setShowGrid] = useState(true);
  const [showPits, setShowPits] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(86);
  const [heatmapOpacity, setHeatmapOpacity] = useState(75);
  const [spectraAvailable, setSpectraAvailable] = useState<boolean | null>(null);
  const [spectraMeta, setSpectraMeta] = useState<{mzMin?: number; mzMax?: number; mzCount?: number}>({});
  const [spectraVersion, setSpectraVersion] = useState(0);
  const [ionData, setIonData] = useState<IonExtractionResult | null>(null);
  const ionDataRef = useRef(ionData);
  ionDataRef.current = ionData;
  const [fieldData, setFieldData] = useState<FieldIntensities | null>(null);
  const fieldRequestRef = useRef(0);
  const [intensityVersion, setIntensityVersion] = useState(0);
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
  const shellRef = useRef<HTMLDivElement | null>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);
  const sessionKey = `spatialbridge:session:${project.id}`;
  const [messageApi, holder] = message.useMessage();
  const report = project.report;
  const mapping = report?.spatial_mapping;
  const maldiAvailable = Boolean(mapping?.available && mapping.spot_cache);
  const automaticValuesAvailable = maldiAvailable && mapping?.automatic_values_enabled !== false;
  const allMappedRasters = (mapping?.mapped_rasters?.length ?? 0) > 1;
  const estimatedMapping = mapping?.estimation?.enabled === true;
  const estimatedStatus = language === 'zh' ? '估计配准' : 'Estimated registration';
  const identityNotice = !estimatedMapping && mapping?.automatic_values_enabled === false
    ? (language === 'zh'
      ? `${mapping.mapped_rasters?.length ?? 0} 个采样区域已配准。裁切方向的绝对行号待复核（约 ±${mapping.identity_validation?.row_offset_uncertainty_steps ?? '?'} 行）；可查看网格，自动取值和带值导出暂不可用。`
      : `${mapping.mapped_rasters?.length ?? 0} acquisition regions aligned. Absolute row IDs along the cropped axis need review (about ±${mapping.identity_validation?.row_offset_uncertainty_steps ?? '?'} rows). Grid viewing is available; automatic values and value exports are disabled.`)
    : '';
  const valueFields = mapping?.value_fields?.length ? mapping.value_fields : (report?.maldi_data?.value_fields ?? []);
  const selectedFieldKey = valueFields[0]?.key ?? '';
  const loadFieldIntensities = useCallback(async () => {
    const token = ++fieldRequestRef.current;
    const data = await apiFetch<FieldIntensities>(`/projects/${encodeURIComponent(project.id)}/spots/intensities?field=${encodeURIComponent(selectedFieldKey)}`);
    if (token === fieldRequestRef.current) setFieldData(data);
  }, [project.id, selectedFieldKey]);

  useEffect(() => {
    setFieldData(null);
    if (!automaticValuesAvailable || !selectedFieldKey) return;
    void loadFieldIntensities().catch(() => {});
    return () => { fieldRequestRef.current += 1; };
  }, [automaticValuesAvailable, selectedFieldKey, loadFieldIntensities]);

  const zenActive = !sidebarOpen && !bottomOpen && !inspectorOpen;

  const toggleZenMode = useCallback(() => {
    if (!sidebarOpen && !bottomOpen && !inspectorOpen) {
      const prev = zenSnapshotRef.current;
      setSidebarOpen(prev?.sidebarOpen ?? window.innerWidth > 900);
      setBottomOpen(prev?.bottomOpen ?? false);
      setInspectorOpen(prev?.inspectorOpen ?? false);
      zenSnapshotRef.current = null;
      return;
    }
    zenSnapshotRef.current = {sidebarOpen, bottomOpen, inspectorOpen};
    setSidebarOpen(false);
    setBottomOpen(false);
    setInspectorOpen(false);
  }, [sidebarOpen, bottomOpen, inspectorOpen]);

  const handleActivityClick = (tab: ActivityTab) => {
    if (sidebarOpen && activityTab === tab) {
      setSidebarOpen(false);
      return;
    }
    setActivityTab(tab);
    setSidebarOpen(true);
  };

  const openBottomPanel = useCallback((tab?: BottomPanelTab) => {
    if (tab) setBottomTab(tab);
    setBottomOpen(true);
  }, []);

  const resetLayout = () => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    setInspectorWidth(DEFAULT_INSPECTOR_WIDTH);
    setBottomHeight(DEFAULT_BOTTOM_HEIGHT);
    setBottomMaximized(false);
    setSidebarOpen(window.innerWidth > 900);
    setBottomOpen(false);
    setInspectorOpen(Boolean(selectedSpot));
    setActivityTab('layers');
    messageApi.success(t.workbench.layoutResetDone);
  };

  // Drag-resize handlers for VS Code-style sashes
  const startSashDrag = (target: 'sidebar' | 'inspector' | 'bottom') => (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startSidebarW = sidebarWidth;
    const startInspectorW = inspectorWidth;
    const startBottomH = bottomHeight;
    setResizingTarget(target);
    document.body.style.cursor = target === 'bottom' ? 'row-resize' : 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      const shellW = shellRef.current?.clientWidth ?? window.innerWidth;
      const centerH = centerRef.current?.clientHeight ?? window.innerHeight - 100;
      if (target === 'sidebar') {
        const maxW = Math.min(540, Math.max(300, shellW - 360));
        setSidebarWidth(clamp(startSidebarW + (moveEvent.clientX - startX), 248, maxW));
      } else if (target === 'inspector') {
        const maxW = Math.min(540, Math.max(300, shellW - 360));
        setInspectorWidth(clamp(startInspectorW - (moveEvent.clientX - startX), 280, maxW));
      } else {
        setBottomMaximized(false);
        const maxH = Math.max(240, Math.round(centerH * 0.7));
        setBottomHeight(clamp(startBottomH - (moveEvent.clientY - startY), 180, maxH));
      }
    };

    const onUp = () => {
      setResizingTarget(null);
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (target?.isContentEditable) return;

      if (event.metaKey || event.ctrlKey) {
        const lower = event.key.toLowerCase();
        if (lower === 'b' && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          setSidebarOpen((v) => !v);
          return;
        }
        if (lower === 'j' && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          setBottomOpen((v) => !v);
          return;
        }
        if (lower === 'i' && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          setInspectorOpen((v) => !v);
          return;
        }
        if (event.key === '\\' && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          toggleZenMode();
          return;
        }
        return;
      }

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
  }, [toggleZenMode]);

  useEffect(() => () => {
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
    apiFetch<SpotOverlayResponse>(`/projects/${project!.id}/spots/overlay?mapped=true${allMappedRasters ? '' : `&raster=${mapping?.primary_raster ?? 0}`}`)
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
  }, [maldiAvailable, allMappedRasters, mapping?.calibration_version, mapping?.detected_pit_count, mapping?.primary_raster, messageApi, project?.id, project?.status]);

  useEffect(() => {
    spotRequestRef.current += 1;
    setSelectedSpot(null);
    setSpotLoading(false);
  }, [mapping?.calibration_version]);

  const upwardOffsetSign = useMemo(
    () => upwardRowOffsetSign(gridPoints, mapping?.identity_validation?.cropped_axis),
    [gridPoints, mapping?.identity_validation?.cropped_axis],
  );

  useEffect(() => {
    ionRequestRef.current += 1;
    setIonData(null);
    setShowIonHeatmap(false);
    setIonLoading(false);
    setIonError('');
    setIonConfig({channelIndex: 0, colormap: 'viridis', scaleMode: 'p99', hideZeros: false});
    return () => {
      ionRequestRef.current += 1;
    };
  }, [project.id]);

  useEffect(() => {
    let active = true;
    if (project.status !== 'ready' || !maldiAvailable) {
      setSpectraAvailable(null);
      setSpectraMeta({});
      return () => { active = false; };
    }
    apiFetch<{available?: boolean; mz_min?: number; mz_max?: number; mz_count?: number}>(`/projects/${encodeURIComponent(project.id)}/spectra`)
      .then((res) => {
        if (!active) return;
        setSpectraAvailable(Boolean(res.available));
        setSpectraMeta({mzMin: res.mz_min, mzMax: res.mz_max, mzCount: res.mz_count});
      })
      .catch(() => {
        if (active) setSpectraAvailable(null);
      });
    return () => { active = false; };
  }, [project.id, project.status, maldiAvailable, spectraVersion]);

  const ionBuilt = useMemo(
    () => (ionData ? buildIonHeatmapColors(ionData, ionConfig, allMappedRasters ? undefined : mapping?.primary_raster ?? 0) : null),
    [ionData, ionConfig, allMappedRasters, mapping?.primary_raster],
  );
  const fieldBuilt = useMemo(
    () => fieldData?.has_overrides ? buildIntensityHeatmapColors(fieldData, ionConfig, allMappedRasters ? undefined : mapping?.primary_raster ?? 0) : null,
    [fieldData, ionConfig, allMappedRasters, mapping?.primary_raster],
  );
  const editingIon = Boolean(showIonHeatmap && ionBuilt && automaticValuesAvailable);
  const canvasShowHeatmap = automaticValuesAvailable && (editingIon || Boolean(fieldBuilt));
  const canvasHeatmapColors = (editingIon ? ionBuilt?.colors : fieldBuilt?.colors) ?? EMPTY_HEATMAP_COLORS;
  const activeIonChannel = ionData ? (ionData.channels[ionConfig.channelIndex] ?? ionData.channels[0]) : undefined;

  const saveSpotIntensity = async (value: number | null) => {
    if (!selectedSpot) return;
    const spotId = selectedSpot.spot_id;
    const source = ionData;
    const ion = editingIon && activeIonChannel ? activeIonChannel : null;
    const result = await apiFetch<SavedIntensity>(`/projects/${encodeURIComponent(project.id)}/spots/${spotId}/intensity`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(ion && source ? {
        value, ion: {mz: ion.mz, tolerance: ion.tolerance, unit: ion.unit},
        aggregation: source.aggregation, normalization: source.normalization, region: source.region ?? null,
      } : {value, field: selectedFieldKey}),
    });
    if (ion && source) {
      setIntensityVersion((version) => version + 1);
      // Update the current extraction immediately; the server applies the same
      // override to subsequent extractions and exports.
      if (ionDataRef.current === source) {
        setIonData({...source, channels: source.channels.map((channel) => {
          if (channel.mz !== ion.mz || channel.tolerance !== ion.tolerance || channel.unit !== ion.unit) return channel;
          const originals = {...channel.manual_originals};
          if (result.manual_value && result.original_value != null) originals[spotId] = result.original_value;
          else delete originals[spotId];
          return {
            ...channel,
            manual_originals: originals,
            intensities: channel.intensities.map((original, index) => source.spot_ids[index] === spotId ? result.value ?? 0 : original),
          };
        })});
      }
    } else {
      setSelectedSpot((current) => current?.spot_id === spotId ? {
        ...current, ...result,
        normalizations: current.normalizations?.map((field) => field.key === selectedFieldKey ? {...field, value: result.value} : field),
      } : current);
      await loadFieldIntensities();
    }
  };

  const handleApplyIonHeatmap = (data: IonExtractionResult, channelIndex: number) => {
    if (!automaticValuesAvailable) return;
    const safeIdx = Math.min(Math.max(0, channelIndex), Math.max(0, data.channels.length - 1));
    setIonData(data);
    setIonConfig((prev) => ({...prev, channelIndex: safeIdx}));
    setShowIonHeatmap(true);
    setIonError('');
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
    if (!automaticValuesAvailable) {
      setIonError(identityNotice || t.workbench.ionHeatmapNeedMapping);
      return;
    }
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

    const hydrateSettings = (settings: Partial<WorkspaceSettings>, nextLayer: ViewLayer) => {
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
      if (settings.activityTab === 'layers' || settings.activityTab === 'ion' || settings.activityTab === 'report' || settings.activityTab === 'settings') {
        setActivityTab(settings.activityTab);
      }
      if (typeof settings.sidebarWidth === 'number') setSidebarWidth(clamp(settings.sidebarWidth, 248, 540));
      if (typeof settings.bottomOpen === 'boolean') setBottomOpen(settings.bottomOpen);
      if (settings.bottomTab === 'picker' || settings.bottomTab === 'table') setBottomTab(settings.bottomTab);
      if (typeof settings.bottomHeight === 'number') setBottomHeight(clamp(settings.bottomHeight, 180, 520));
      if (typeof settings.inspectorOpen === 'boolean') setInspectorOpen(settings.inspectorOpen);
      if (typeof settings.inspectorWidth === 'number') setInspectorWidth(clamp(settings.inspectorWidth, 280, 540));
      setLayer(nextLayer);
    };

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
        hydrateSettings(settings, nextLayer);
        sessionHydratedRef.current = true;
        setSelectedSpot(null);
      })
      .catch(() => {
        if (!active) return;
        setManualPoints([]);
        const next = selectInitialViewport(session) as Viewport;
        const settings = session?.settings ?? {};
        const nextLayer: ViewLayer = settings.layer === 'after' || settings.layer === 'pre'
          ? settings.layer
          : next.layer === 'after' ? 'after' : 'pre';
        viewportRef.current = next;
        setViewport(next);
        setViewerInitial({...next, layer: nextLayer});
        hydrateSettings(settings, nextLayer);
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
      activityTab,
      sidebarWidth,
      bottomOpen,
      bottomTab,
      bottomHeight,
      inspectorOpen,
      inspectorWidth,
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
  }, [
    activityTab,
    bottomHeight,
    bottomOpen,
    bottomTab,
    comparePosition,
    currentLayer,
    inspectorOpen,
    inspectorWidth,
    lensFixed,
    lensOverlap,
    lensSize,
    mode,
    overlayOpacity,
    reducedMotion,
    sessionKey,
    showGrid,
    showPits,
    sidebarOpen,
    sidebarWidth,
    swapLayers,
    viewport,
  ]);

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
    setSwapLayers((prev) => !prev);
  };

  const handleSpotSelect = async (point: {x: number; y: number; layer: string}) => {
    if (mapping?.automatic_values_enabled === false) {
      messageApi.info(identityNotice);
      return;
    }
    if (!maldiAvailable) {
      messageApi.info(t.workbench.noCachedSbdSpots);
      return;
    }
    const requestId = spotRequestRef.current + 1;
    spotRequestRef.current = requestId;
    setSelectedSpot(null);
    setSpotLoading(true);
    setInspectorOpen(true);
    try {
      const fieldQuery = selectedFieldKey ? `&field=${encodeURIComponent(selectedFieldKey)}` : '';
      const match = await apiFetch<NearestSpot>(
        `/projects/${project.id}/spots/nearest?x=${encodeURIComponent(point.x)}&y=${encodeURIComponent(point.y)}&layer=${encodeURIComponent(point.layer)}&detected_only=false&max_distance=45${fieldQuery}`,
      );
      if (requestId !== spotRequestRef.current) return;
      if (!match.found) {
        messageApi.info(t.workbench.noSpotNearClick(match.reason ? errorText(match.reason, language) : undefined));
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
  const reliableScale = !estimatedMapping && maldiAvailable && mapping?.status === 'calibrated' &&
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
  const rasterText = allMappedRasters ? `Raster ${mapping?.mapped_rasters?.join(', ')}`
    : mapping?.primary_raster == null ? 'Raster —' : `Raster ${mapping.primary_raster}`;
  const coordinateText = viewport.imageX == null || viewport.imageY == null
    ? t.workbench.coordEmpty
    : t.workbench.coordPrefix(Math.round(viewport.imageX).toLocaleString(), Math.round(viewport.imageY).toLocaleString());
  const projectLabel = projectName(project, language);
  const mappingSuccess = !estimatedMapping && mapping?.status === 'calibrated';

  const handleGoHome = () => {
    spotRequestRef.current += 1;
    setSelectedSpot(null);
    setSpotLoading(false);
    onHome();
  };

  const sidebarTitle = activityTab === 'layers'
    ? t.workbench.activityLayers
    : activityTab === 'ion'
      ? t.workbench.activityIon
      : activityTab === 'report'
        ? t.workbench.activityReport
        : t.workbench.activitySettings;

  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';

  return (
    <>
      {holder}
      <div className={`workspace-app redesigned-workspace${reducedMotion ? ' motion-reduced' : ''}`}>
        <AppHeader
          className="app-header--workbench"
          onHome={handleGoHome}
          projectTitle={projectLabel}
          projectTooltip={`${projectLabel} · ${project.id.slice(0, 8)}`}
          status={!mappingSuccess ? {
            label: estimatedMapping ? estimatedStatus : mapping?.available ? t.workbench.pendingReview : t.workbench.imageReady,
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
              <div className="wb-header-layout-group" role="group" aria-label="workbench-layout">
                <Tooltip title={t.workbench.toggleSidebar}>
                  <button
                    type="button"
                    className={`wb-layout-btn${sidebarOpen ? ' is-active' : ''}`}
                    onClick={() => setSidebarOpen((v) => !v)}
                    aria-label={t.workbench.toggleSidebar}
                    aria-pressed={sidebarOpen}
                  >
                    <PanelLeft size={15} strokeWidth={1.8} />
                  </button>
                </Tooltip>
                <Tooltip title={t.workbench.toggleBottomPanel}>
                  <button
                    type="button"
                    className={`wb-layout-btn${bottomOpen ? ' is-active' : ''}`}
                    onClick={() => setBottomOpen((v) => !v)}
                    aria-label={t.workbench.toggleBottomPanel}
                    aria-pressed={bottomOpen}
                  >
                    <PanelBottom size={15} strokeWidth={1.8} />
                  </button>
                </Tooltip>
                <Tooltip title={t.workbench.toggleInspector}>
                  <button
                    type="button"
                    className={`wb-layout-btn${inspectorOpen ? ' is-active' : ''}`}
                    onClick={() => setInspectorOpen((v) => !v)}
                    aria-label={t.workbench.toggleInspector}
                    aria-pressed={inspectorOpen}
                  >
                    <PanelRight size={15} strokeWidth={1.8} />
                  </button>
                </Tooltip>
                <Tooltip title={zenActive ? t.workbench.exitZenMode : t.workbench.zenMode}>
                  <button
                    type="button"
                    className={`wb-layout-btn${zenActive ? ' is-active' : ''}`}
                    onClick={toggleZenMode}
                    aria-label={zenActive ? t.workbench.exitZenMode : t.workbench.zenMode}
                    aria-pressed={zenActive}
                  >
                    {zenActive ? <Minimize2 size={14} strokeWidth={1.8} /> : <Maximize2 size={14} strokeWidth={1.8} />}
                  </button>
                </Tooltip>
              </div>
              <Tooltip title={<TranslatedText text={identityNotice || (automaticValuesAvailable ? t.workbench.exportCsvTooltip : t.workbench.exportCsvNoDataTooltip)} />}>
                <Button type="text" icon={<DownloadOutlined />} disabled={!automaticValuesAvailable} href={automaticValuesAvailable ? `${apiUrl(`/projects/${project.id}/burn-pits.csv`)}${selectedFieldKey ? `?field=${encodeURIComponent(selectedFieldKey)}` : ''}` : undefined} target="_blank"><TranslatedText text={t.workbench.exportCsvBtn} /></Button>
              </Tooltip>
            </>
          }
          mobileActions={
            <Dropdown
              className="mobile-actions"
              menu={{items: [
                {key: 'layers', label: t.workbench.activityLayers},
                {key: 'ion', label: t.workbench.activityIon},
                {key: 'report', label: t.workbench.activityReport},
                {key: 'spectrum', label: t.workbench.panelSpectrumPicker},
                {key: 'inspector', label: t.workbench.inspectorTitle},
                {key: 'export', label: t.workbench.exportCsvAction, disabled: !automaticValuesAvailable},
                {key: 'lang', label: language === 'zh' ? 'English (EN)' : '中文版 (ZH)'},
                {key: 'home', label: t.common.backHome},
              ], onClick: ({key}) => {
                if (key === 'layers' || key === 'ion' || key === 'report') {
                  setActivityTab(key);
                  setSidebarOpen(true);
                }
                if (key === 'spectrum') openBottomPanel('picker');
                if (key === 'inspector') setInspectorOpen((v) => !v);
                if (key === 'export' && automaticValuesAvailable) window.open(`${apiUrl(`/projects/${project.id}/burn-pits.csv`)}${selectedFieldKey ? `?field=${encodeURIComponent(selectedFieldKey)}` : ''}`, '_blank');
                if (key === 'lang') toggleLanguage();
                if (key === 'home') handleGoHome();
              }}}
            >
              <Button size="small" aria-label={t.common.moreActions} icon={<MoreOutlined />} />
            </Dropdown>
          }
        />

        <div ref={shellRef} className={`wb-shell${resizingTarget ? ' is-resizing' : ''}`}>
          {/* Far-left VS Code Activity Bar */}
          <nav className="wb-activity-bar" aria-label="Workbench Activity Bar">
            <div className="wb-activity-group">
              <Tooltip title={t.workbench.activityLayers} placement="right">
                <button
                  type="button"
                  className={`wb-activity-btn${sidebarOpen && activityTab === 'layers' ? ' is-active' : ''}`}
                  onClick={() => handleActivityClick('layers')}
                  aria-label={t.workbench.activityLayers}
                  aria-pressed={sidebarOpen && activityTab === 'layers'}
                >
                  <Layers size={18} strokeWidth={1.75} />
                </button>
              </Tooltip>

              <Tooltip title={t.workbench.activityIon} placement="right">
                <button
                  type="button"
                  className={`wb-activity-btn${sidebarOpen && activityTab === 'ion' ? ' is-active' : ''}`}
                  onClick={() => handleActivityClick('ion')}
                  aria-label={t.workbench.activityIon}
                  aria-pressed={sidebarOpen && activityTab === 'ion'}
                >
                  <Flame size={18} strokeWidth={1.75} />
                  {canvasShowHeatmap && <span className="wb-activity-badge" aria-hidden="true" />}
                </button>
              </Tooltip>

              <Tooltip title={t.workbench.activityReport} placement="right">
                <button
                  type="button"
                  className={`wb-activity-btn${sidebarOpen && activityTab === 'report' ? ' is-active' : ''}`}
                  onClick={() => handleActivityClick('report')}
                  aria-label={t.workbench.activityReport}
                  aria-pressed={sidebarOpen && activityTab === 'report'}
                >
                  <FileCheck2 size={18} strokeWidth={1.75} />
                </button>
              </Tooltip>

              <Tooltip title={t.workbench.toggleBottomPanel} placement="right">
                <button
                  type="button"
                  className={`wb-activity-btn${bottomOpen ? ' is-active' : ''}`}
                  onClick={() => setBottomOpen((v) => !v)}
                  aria-label={t.workbench.toggleBottomPanel}
                  aria-pressed={bottomOpen}
                >
                  <LineChart size={18} strokeWidth={1.75} />
                </button>
              </Tooltip>
            </div>

            <div className="wb-activity-group">
              <Tooltip title={t.workbench.activitySettings} placement="right">
                <button
                  type="button"
                  className={`wb-activity-btn${sidebarOpen && activityTab === 'settings' ? ' is-active' : ''}`}
                  onClick={() => handleActivityClick('settings')}
                  aria-label={t.workbench.activitySettings}
                  aria-pressed={sidebarOpen && activityTab === 'settings'}
                >
                  <Settings2 size={18} strokeWidth={1.75} />
                </button>
              </Tooltip>
            </div>
          </nav>

          {/* Left Primary Resizable Sidebar */}
          <aside
            className={`wb-sidebar${sidebarOpen ? '' : ' is-collapsed'}`}
            style={{width: sidebarOpen ? sidebarWidth : 0}}
            aria-label={sidebarTitle}
          >
            <div className="wb-panel-header">
              <span className="wb-panel-title"><TranslatedText text={sidebarTitle} /></span>
              <div className="wb-panel-actions">
                <Tooltip title={<TranslatedText text={t.workbench.collapseSidebar} />}>
                  <button type="button" className="icon-button" onClick={() => setSidebarOpen(false)} aria-label={t.workbench.collapseSidebar}>
                    <PanelLeftClose size={15} strokeWidth={1.8} />
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className="wb-panel-scroll">
              {activityTab === 'layers' && (
                <>
                  <section className="control-section project-summary">
                    <div className="section-heading"><span><TranslatedText text={t.workbench.projectInfo} /></span></div>
                    <div className="summary-row"><span><TranslatedText text={t.workbench.projectName} /></span><strong title={projectLabel}><TranslatedText text={projectLabel} /></strong></div>
                    {!mappingSuccess && <div className="summary-row"><span><TranslatedText text={t.workbench.regStatus} /></span><strong className="summary-muted"><TranslatedText text={estimatedMapping ? estimatedStatus : mapping?.automatic_values_enabled === false ? (language === 'zh' ? '区域已配准，编号待复核' : 'Regions aligned; IDs need review') : mapping?.available ? t.workbench.pendingReview : report?.maldi_data?.available ? t.workbench.sbdReadNotMapped : t.workbench.noMassSpecData} /></strong></div>}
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
                      ? t.workbench.sbdNotMappedWarning(mapping?.reason ? errorText(mapping.reason, language) : undefined)
                      : t.workbench.noSbdWarning} /></div>}
                    {identityNotice && <div className="sidebar-empty-note"><TranslatedText text={identityNotice} /></div>}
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
                </>
              )}

              {activityTab === 'ion' && (
                <section className="control-section ion-section" style={{borderTop: 0}}>
                  <div className="section-heading">
                    <span><TranslatedText text={t.workbench.ionHeatmapTitle} /></span>
                    <Switch
                      size="small"
                      aria-label={t.workbench.ionHeatmapToggle}
                      checked={showIonHeatmap}
                      disabled={!ionBuilt || !automaticValuesAvailable}
                      onChange={setShowIonHeatmap}
                    />
                  </div>
                  {!automaticValuesAvailable ? (
                    <>
                      <div className="sidebar-empty-note"><TranslatedText text={identityNotice || t.workbench.ionHeatmapNeedMapping} /></div>
                      {mapping?.identity_validation?.resolved === false && mapping?.coordinate_model && (
                        <Button size="small" block style={{marginTop: 10}} onClick={() => setActivityTab('report')}>
                          {language === 'zh' ? '前往配准报告设置行号假设' : 'Set a row assumption in the registration report'}
                        </Button>
                      )}
                    </>
                  ) : spectraAvailable === false ? (
                    <>
                      <div className="sidebar-empty-note"><TranslatedText text={t.workbench.ionHeatmapNeedFullSbd} /></div>
                      <Button size="small" style={{marginTop: 8}} onClick={() => openBottomPanel('table')}>
                        <TranslatedText text={t.workbench.ionHeatmapLinkSbd} />
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="parameter-block ion-query-block" style={{marginTop: 4}}>
                        <div className="ion-quick-form">
                          <Segmented
                            size="small"
                            block
                            value={quickInputMode}
                            onChange={(val) => setQuickInputMode(val as 'peak' | 'range')}
                            options={[
                              {value: 'peak', label: language === 'zh' ? '单峰' : 'Peak'},
                              {value: 'range', label: language === 'zh' ? '区间' : 'Range'},
                            ]}
                          />

                          {quickInputMode === 'peak' ? (
                            <>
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
                                  chipColor="#ffffff"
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
                            </>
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

                          <Button size="small" type="primary" block icon={<HeatMapOutlined />} loading={ionLoading} onClick={() => void generateQuickIonHeatmap()}>
                            <TranslatedText text={ionLoading ? t.workbench.ionHeatmapGenerating : t.workbench.ionHeatmapGenerate} />
                          </Button>
                        </div>
                      </div>

                      {ionData && ionBuilt && activeIonChannel && (
                        <>
                          {ionData.channels.length > 1 ? (
                            <div className="ion-control-item ion-channel-select">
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
                            <div className="parameter-block ion-active-summary">
                              <strong>m/z {activeIonChannel.mz} ± {activeIonChannel.tolerance} {activeIonChannel.unit}</strong>
                              <span>{ionData.aggregation} · {activeIonChannel.bin_count} bins{ionData.normalization ? ` · ${ionData.normalization}` : ''}</span>
                            </div>
                          )}
                          <div className="ion-colorbar-wrap">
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
                            <div className="parameter-block opacity-block">
                              <div className="parameter-label"><span><TranslatedText text={t.workbench.heatmapOpacity} /></span><span className="parameter-value">{heatmapOpacity}%</span></div>
                              <Slider min={0} max={100} value={heatmapOpacity} onChange={setHeatmapOpacity} tooltip={{formatter: (value) => `${value}%`}} />
                            </div>
                          )}
                          <div className="ion-controls-grid">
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
                          <div className="switch-row ion-hide-zeros-row">
                            <span><TranslatedText text={t.workbench.ionHeatmapHideZeros} /></span>
                            <Switch size="small" checked={ionConfig.hideZeros} onChange={(hideZeros) => setIonConfig((prev) => ({...prev, hideZeros}))} />
                          </div>
                        </>
                      )}

                      {ionError && <Alert type="error" showIcon message={ionError} style={{marginTop: 10}} />}

                      <div className="ion-section-actions" style={{flexDirection: 'column', alignItems: 'stretch', gap: 6, marginTop: 12}}>
                        <Button size="small" icon={<LineChartOutlined />} onClick={() => openBottomPanel('picker')}>
                          <TranslatedText text={t.workbench.openBottomSpectrum} />
                        </Button>
                        <Button size="small" icon={<TableProperties size={13} strokeWidth={1.8} />} onClick={() => openBottomPanel('table')}>
                          <TranslatedText text={t.workbench.openChannelTable} />
                        </Button>
                      </div>
                    </>
                  )}
                </section>
              )}

              {activityTab === 'report' && (
                <WorkbenchReportView
                  projectId={project.id}
                  report={report}
                  preSource={preSource}
                  afterSource={afterSource}
                  activeRegistration={activeRegistration}
                  mapping={mapping}
                  mappingSuccess={mappingSuccess}
                  autoPitTotal={autoPitTotal}
                  onProjectChange={(updated) => {
                    if (updated.report?.spatial_mapping?.calibration_version !== mapping?.calibration_version) {
                      setViewerInitial({...viewportRef.current, layer: currentLayer});
                      setGridPoints([]);
                    }
                    onProjectChange(updated);
                  }}
                  upwardOffsetSign={upwardOffsetSign}
                />
              )}

              {activityTab === 'settings' && (
                <div className="wb-settings-view">
                  <section className="control-section" style={{borderTop: 0}}>
                    <div className="section-heading"><span><TranslatedText text={t.workbench.preferencesTitle} /></span></div>
                    <div className="switch-row">
                      <span><TranslatedText text={t.workbench.reduceMotion} /></span>
                      <Switch size="small" checked={reducedMotion} onChange={setReducedMotion} />
                    </div>
                    <Button size="small" block icon={<RotateCcw size={13} strokeWidth={1.8} />} onClick={resetLayout} style={{marginTop: 10}}>
                      <TranslatedText text={t.workbench.resetLayout} />
                    </Button>
                  </section>

                  <section className="control-section">
                    <div className="section-heading"><span><TranslatedText text={t.workbench.shortcutsTitle} /></span></div>
                    <div className="wb-shortcut-list">
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutToggleSidebar} /></span>
                        <kbd className="wb-shortcut-kbd">{modKey}B</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutToggleBottom} /></span>
                        <kbd className="wb-shortcut-kbd">{modKey}J</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutToggleInspector} /></span>
                        <kbd className="wb-shortcut-kbd">{modKey}I</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutZenMode} /></span>
                        <kbd className="wb-shortcut-kbd">{modKey}\</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutZoom} /></span>
                        <kbd className="wb-shortcut-kbd">+ / −</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutFit} /></span>
                        <kbd className="wb-shortcut-kbd">H</kbd>
                      </div>
                      <div className="wb-shortcut-row">
                        <span><TranslatedText text={t.workbench.shortcutLocate} /></span>
                        <kbd className="wb-shortcut-kbd">L</kbd>
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </div>
          </aside>

          {sidebarOpen && (
            <div
              className={`wb-sash wb-sash--vertical${resizingTarget === 'sidebar' ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startSashDrag('sidebar')}
            />
          )}

          {/* Center Stage: Canvas + Resizable Bottom Spectrum/Data Panel */}
          <div ref={centerRef} className="wb-center">
            <main className="wb-canvas-stage">
              {viewLoaded ? (
                <div className="canvas-shell" style={{height: '100%'}}>
                  <CanvasViewer
                    key={`${project.id}:${mapping?.calibration_version ?? ''}`}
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
                  {((showPits && maldiAvailable) || (showGrid && gridPoints.length > 0)) && (
                    <div className="canvas-legend">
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
                    </div>
                  )}
                </div>
              ) : (
                <div className="canvas-empty"><div className="loading-stack"><Spin /><span><TranslatedText text={t.workbench.loadingView} /></span></div></div>
              )}
            </main>

            {bottomOpen && (
              <>
                <div
                  className={`wb-sash wb-sash--horizontal${resizingTarget === 'bottom' ? ' is-dragging' : ''}`}
                  role="separator"
                  aria-orientation="horizontal"
                  onPointerDown={startSashDrag('bottom')}
                />
                <section
                  className="wb-bottom-panel"
                  style={{height: bottomMaximized ? '62%' : bottomHeight}}
                  aria-label={t.workbench.spectrumDockTitle}
                >
                  <div className="wb-bottom-header">
                    <div className="wb-bottom-tabs" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={bottomTab === 'picker'}
                        className={`wb-bottom-tab${bottomTab === 'picker' ? ' is-active' : ''}`}
                        onClick={() => setBottomTab('picker')}
                      >
                        <LineChartOutlined />
                        <span><TranslatedText text={t.workbench.panelSpectrumPicker} /></span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={bottomTab === 'table'}
                        className={`wb-bottom-tab${bottomTab === 'table' ? ' is-active' : ''}`}
                        onClick={() => setBottomTab('table')}
                      >
                        <TableProperties size={13} strokeWidth={1.8} />
                        <span><TranslatedText text={t.workbench.panelChannelsTable} /></span>
                        {ionData?.channels.length ? <span className="wb-bottom-tab-pill">{ionData.channels.length}</span> : null}
                      </button>
                    </div>

                    <div className="wb-bottom-meta">
                      {activeIonChannel && (
                        <span>
                          m/z {formatMz(activeIonChannel.mz, 4)} (±{activeIonChannel.tolerance} {activeIonChannel.unit})
                        </span>
                      )}
                      {ionLoading && <Spin size="small" />}
                    </div>

                    <div className="wb-panel-actions">
                      <Tooltip title={bottomMaximized ? t.workbench.restorePanel : t.workbench.maximizePanel}>
                        <button
                          type="button"
                          className="icon-button"
                          onClick={() => setBottomMaximized((v) => !v)}
                          aria-label={bottomMaximized ? t.workbench.restorePanel : t.workbench.maximizePanel}
                        >
                          {bottomMaximized ? <Minimize2 size={14} strokeWidth={1.8} /> : <Maximize2 size={14} strokeWidth={1.8} />}
                        </button>
                      </Tooltip>
                      <Tooltip title={t.workbench.closePanel}>
                        <button
                          type="button"
                          className="icon-button"
                          onClick={() => {
                            setBottomOpen(false);
                            setBottomMaximized(false);
                          }}
                          aria-label={t.workbench.closePanel}
                        >
                          <CloseOutlined />
                        </button>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="wb-bottom-body">
                    {bottomTab === 'picker' ? (
                      maldiAvailable && spectraAvailable !== false ? (
                        <SpectrumDock
                          projectId={project.id}
                          open={bottomOpen && bottomTab === 'picker'}
                          embedded
                          onToggleOpen={setBottomOpen}
                          onMetaChange={setSpectraMeta}
                          canOverlay={automaticValuesAvailable}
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
                          onOpenAdvanced={() => setBottomTab('table')}
                        />
                      ) : (
                        <div className="wb-bottom-table-wrap">
                          <Alert
                            type="info"
                            showIcon
                            message={!maldiAvailable ? t.workbench.ionHeatmapNeedMapping : t.workbench.ionHeatmapNeedFullSbd}
                            action={maldiAvailable ? (
                              <Button size="small" onClick={() => setBottomTab('table')}>
                                <TranslatedText text={t.workbench.ionHeatmapLinkSbd} />
                              </Button>
                            ) : undefined}
                          />
                        </div>
                      )
                    ) : (
                      <div className="wb-bottom-table-wrap">
                        <SpectraPanel
                          key={project.id}
                          projectId={project.id}
                          initialIons={ionData}
                          intensityVersion={intensityVersion}
                          activeChannelIndex={ionConfig.channelIndex}
                          canOverlay={automaticValuesAvailable}
                          onApplyIonHeatmap={handleApplyIonHeatmap}
                          onSourceReady={(available) => {
                            setSpectraAvailable(available);
                            if (available) setSpectraVersion((v) => v + 1);
                          }}
                        />
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}
          </div>

          {inspectorOpen && (
            <div
              className={`wb-sash wb-sash--vertical${resizingTarget === 'inspector' ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startSashDrag('inspector')}
            />
          )}

          {/* Right Secondary Resizable Inspector */}
          <aside
            className={`wb-inspector${inspectorOpen ? '' : ' is-collapsed'}`}
            style={{width: inspectorOpen ? inspectorWidth : 0}}
            aria-label={t.workbench.inspectorTitle}
          >
            <div className="wb-panel-header">
              <span className="wb-panel-title">
                <Crosshair size={14} strokeWidth={1.8} />
                <TranslatedText text={t.workbench.inspectorTitle} />
              </span>
              <div className="wb-panel-actions">
                <Tooltip title={t.workbench.closeSpotDetails}>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => setInspectorOpen(false)}
                    aria-label={t.workbench.closeSpotDetails}
                  >
                    <CloseOutlined />
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className="wb-panel-scroll">
              {spotLoading ? (
                <motion.div className="drawer-loading" initial={{opacity: 0}} animate={{opacity: 1}} transition={{duration: reducedMotion ? 0 : .18}}>
                  <Spin />
                  <span><TranslatedText text={t.workbench.loadingSbdData} /></span>
                </motion.div>
              ) : selectedSpot ? (
                <motion.div className="spot-inspector" initial={{opacity: 0, x: 8}} animate={{opacity: 1, x: 0}} transition={{duration: reducedMotion ? 0 : .18}}>
                  <div className="spot-hero">
                    <span className="spot-id">SPOT #{selectedSpot.spot_id}</span>
                    <SpotIntensityEditor
                      key={`${selectedSpot.spot_id}:${editingIon ? JSON.stringify([activeIonChannel?.mz, activeIonChannel?.tolerance, activeIonChannel?.unit, ionData?.aggregation, ionData?.normalization, ionData?.region]) : selectedFieldKey}`}
                      value={editingIon ? ionBuilt?.values.get(selectedSpot.spot_id) : selectedSpot.value}
                      disabled={!automaticValuesAvailable || (editingIon ? !ionBuilt?.values.has(selectedSpot.spot_id) : !selectedFieldKey)}
                      onSave={saveSpotIntensity}
                    />
                  </div>
                  <SpotSpectrum
                    key={`${project.id}:${selectedSpot.spot_id}`}
                    projectId={project.id}
                    spotId={selectedSpot.spot_id}
                    canOverlay={automaticValuesAvailable}
                    onMapPeak={(mz) => void extractIonTargets([{mz: Number(mz.toFixed(6)), tolerance: quickTolerance, unit: quickUnit}], false)}
                    onOpenData={() => openBottomPanel('table')}
                  />
                  {showIonHeatmap && ionBuilt && activeIonChannel && (
                    <div className="inspector-section">
                      <div className="inspector-label"><TranslatedText text={t.workbench.ionHeatmapSpotValue} /></div>
                      <Typography.Paragraph type="secondary"><TranslatedText text={t.workbench.ionHeatmapSpotDesc} /></Typography.Paragraph>
                      {(allMappedRasters || selectedSpot.raster === (mapping?.primary_raster ?? 0)) && ionBuilt.values.has(selectedSpot.spot_id) ? (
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
                  <div className="inspector-section">
                    <div className="inspector-label"><TranslatedText text={t.workbench.normValues} /></div>
                    {selectedSpot.normalizations?.length ? selectedSpot.normalizations.map((value) => (
                      <div className={`inspector-value${value.key === (selectedSpot.field_key ?? selectedFieldKey) ? ' is-selected' : ''}`} key={value.key}>
                        <span>{value.label}</span>
                        <strong>{spotNumber(value.value, 3)}</strong>
                      </div>
                    )) : <Typography.Text type="secondary"><TranslatedText text={t.workbench.noNormValues} /></Typography.Text>}
                  </div>
                  <div className="inspector-section">
                    <div className="inspector-label"><TranslatedText text={t.workbench.spatialCoordInfo} /></div>
                    <Descriptions column={1} size="small">
                      <Descriptions.Item label={<TranslatedText text={t.workbench.rasterLabel} />}>{selectedSpot.raster}</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.gridCoord} />}>({spotNumber(selectedSpot.pre_x, 1)}, {spotNumber(selectedSpot.pre_y, 1)})</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.afterCoord} />}>({spotNumber(selectedSpot.after_x, 1)}, {spotNumber(selectedSpot.after_y, 1)})</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.originalCoord} />}>({spotNumber(selectedSpot.original_x, 0)}, {spotNumber(selectedSpot.original_y, 0)})</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.worldCoord} />}>({spotNumber(selectedSpot.world_x, 3)}, {spotNumber(selectedSpot.world_y, 3)})</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.regOffset} />}>{spotNumber(selectedSpot.distance_px, 2)} px</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.pitConfidence} />}>{spotNumber(selectedSpot.pit_score, 3)}</Descriptions.Item>
                      <Descriptions.Item label={<TranslatedText text={t.workbench.calibrationVer} />}>{selectedSpot.calibration_version ?? '—'}</Descriptions.Item>
                    </Descriptions>
                  </div>
                </motion.div>
              ) : (
                <div className="wb-inspector-empty">
                  <span className="wb-inspector-empty-icon"><Crosshair size={20} strokeWidth={1.7} /></span>
                  <strong><TranslatedText text={t.workbench.inspectorEmptyTitle} /></strong>
                  <p><TranslatedText text={t.workbench.inspectorEmptyDesc} /></p>
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Unified Global Single-Line Status Bar */}
        <footer className="wb-statusbar">
          <div className="wb-statusbar-left">
            <span className="scale-readout">
              {reliableScale && scaleDistance > 0 && <i className="scale-line" style={{width: `${scaleBarWidth}px`}} />}
              <TranslatedText text={scaleText} />
            </span>
            <span><TranslatedText text={coordinateText} /></span>
            <span><TranslatedText text={t.workbench.zoomPrefix(viewport.zoom == null ? '—' : viewport.zoom.toFixed(2))} /></span>
            <span>
              <TranslatedText text={rasterText} /> · <TranslatedText text={t.workbench.totalSpots(mapping?.mapped_spot_count?.toLocaleString() ?? '—')} /> · <TranslatedText text={t.workbench.coordConsistency(Number.isFinite(chainP95) ? `${chainP95!.toFixed(3)} px` : '—')} />
            </span>
          </div>

          <div className="wb-statusbar-right">
            {activeIonChannel && (
              <button
                type="button"
                className={`wb-status-item${canvasShowHeatmap ? ' wb-status-item--accent' : ''}`}
                onClick={() => handleActivityClick('ion')}
              >
                {canvasShowHeatmap && <span className="wb-status-dot" aria-hidden="true" />}
                <span>m/z {formatMz(activeIonChannel.mz, 4)}</span>
              </button>
            )}

            <button
              type="button"
              className={`wb-status-item${bottomOpen ? ' is-active' : ''}`}
              onClick={() => setBottomOpen((v) => !v)}
            >
              <LineChart size={12} strokeWidth={1.9} />
              <span>
                {spectraMeta.mzMin != null && spectraMeta.mzMax != null
                  ? `${spectraMeta.mzMin.toFixed(0)}–${spectraMeta.mzMax.toFixed(0)} m/z`
                  : t.workbench.spectrumDockToggle}
              </span>
            </button>

            <button
              type="button"
              className={`wb-status-item${inspectorOpen ? ' is-active' : ''}`}
              onClick={() => setInspectorOpen((v) => !v)}
            >
              <Crosshair size={12} strokeWidth={1.9} />
              <span className="wb-status-item-label-hide-sm">
                {selectedSpot ? `Spot #${selectedSpot.spot_id}` : t.workbench.inspectorTitle}
              </span>
            </button>

            <span className="wb-status-sep" aria-hidden="true" />

            <Tooltip title={zenActive ? t.workbench.exitZenMode : t.workbench.zenMode} placement="topRight">
              <button
                type="button"
                className={`wb-status-item${zenActive ? ' is-active' : ''}`}
                onClick={toggleZenMode}
                aria-label={zenActive ? t.workbench.exitZenMode : t.workbench.zenMode}
              >
                {zenActive ? <Minimize2 size={12} strokeWidth={1.9} /> : <Maximize2 size={12} strokeWidth={1.9} />}
              </button>
            </Tooltip>
          </div>
        </footer>
      </div>
    </>
  );
}
