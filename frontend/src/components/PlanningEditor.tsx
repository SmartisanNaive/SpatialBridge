import {
  Fragment,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Modal,
  Select,
  Tag,
  Tooltip,
  message,
} from 'antd';
import {
  AimOutlined,
  CheckOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons';
import {
  Columns2,
  Undo2,
  Redo2,
  Crosshair,
  FileCode2,
  Layers,
  Maximize2,
  MousePointer,
  Move,
  PanelBottomClose,
  PanelBottomOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Rows2,
  Save,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {editPlan, newTargets} from '../targetEditing';
import {SequenceOutput} from './SequenceOutput';
import {TemplateUpload} from './TemplateUpload';
import {GeneratingLoader} from './GeneratingLoader';
import {InfoHint} from './InfoHint';
import {PlanOverlayView} from './PlanOverlayView';
import {sha256Hex} from '../hash';
import {apiFetch, apiUrl} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import {
  PLAN_MAX_PAIRS,
  PLAN_MAX_TARGETS,
  buildPlanExportFilename,
  samplingSummary,
  gridAreaSize,
  resolveExportReviewIndex,
  validPositiveRange,
  computeAffineResiduals,
  findNearestPointIndex,
  formatPoint,
  parseTargets,
  planError,
  validatePlanFile,
} from '../planning';
import type {PlanExport, PlanInfo, PlanPair, PlanPoint, PlanProjection, PlanRole, TargetPlan} from '../types';
import {AppHeader} from './AppHeader';
import PlanViewer, {type PlanViewerFocus, type PlanViewerHandle} from './PlanViewer';
import {handleTabListKeyDown} from './tabNavigation';

interface Props {
  id: string;
  info: PlanInfo;
  plan?: TargetPlan | null;
  onTemplate: (info: PlanInfo) => void;
  onSaved?: (plan: TargetPlan) => void;
  onExit: () => void;
}

type ActionMode = 'browse' | 'anchors' | 'targets' | 'move' | 'markers';
type SidebarTab = 'register' | 'targets' | 'export';
type ViewportLayout = 'split' | 'stacked' | 'pre' | 'board';

const JSON_HEADERS = {'Content-Type': 'application/json'};
const TARGET_PAGE_SIZE = 50;
const SPLIT_RATIO_MIN = 0.2;
const SPLIT_RATIO_MAX = 0.8;
const SPLIT_HANDLE_WIDTH = 10;
const SPLIT_VIEWPORT_PADDING = 16;

function clampSplitRatio(value: number): number {
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, value));
}

function initialPlan(info: PlanInfo): TargetPlan {
  const raster = info.raster?.split(',').map(Number);
  return {
    pairs: [],
    nextId: 1,
    targets: [],
    side: null,
    strategy: info.names.mis ? 'standard' : 'single',
    gridDiameter: 20,
    gridArea: null,
    diameter: null,
    confirmed: false,
    append: false,
    prefix: 'SB',
    raster:
      raster?.length === 2 && raster.every((n) => Number.isInteger(n) && n > 0 && n <= 100000)
        ? [raster[0], raster[1]]
        : null,
  };
}

export default function PlanningEditor({id, info, plan, onTemplate, onSaved, onExit}: Props) {
  const {t, language} = useI18n();
  const [msgApi, msgContextHolder] = message.useMessage();
  const [modalApi, modalContextHolder] = Modal.useModal();

  const [history, dispatch] = useReducer(editPlan, {plan: plan ?? initialPlan(info), past: [], future: []});
  const draft = history.plan;
  const [group, setGroup] = useState('');
  const [layers, setLayers] = useState({
    targets: {ideal: true, exported: false},
    export: {ideal: false, exported: true},
  });
  const [showSamples, setShowSamples] = useState(true);
  const [showCoverage, setShowCoverage] = useState(true);
  const [showBeam, setShowBeam] = useState(true);
  const [showAnchors, setShowAnchors] = useState(false);
  const [saved, setSaved] = useState<TargetPlan>(draft);
  const [activeTab, setActiveTab] = useState<SidebarTab>(() =>
    (plan?.pairs.length ?? 0) >= 3 ? 'targets' : 'register',
  );
  const [mode, setMode] = useState<ActionMode>(() => activeTab === 'targets' && !plan?.targets.length ? 'targets' : 'browse');
  const [manualPairOpen, setManualPairOpen] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [splitLayout, setSplitLayout] = useState<'split' | 'stacked'>(() => {
    const preWide = info.pre[0] / Math.max(1, info.pre[1]) >= 2.2;
    const boardWide = info.board[0] / Math.max(1, info.board[1]) >= 2.0;
    return preWide && boardWide ? 'stacked' : 'split';
  });
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [resizingSplit, setResizingSplit] = useState(false);
  const splitRatioRef = useRef(0.5);
  const splitRafRef = useRef<number | null>(null);
  const splitPendingPosRef = useRef<number | null>(null);
  const splitHandleRef = useRef<HTMLDivElement>(null);
  const viewportsRef = useRef<HTMLDivElement>(null);
  const dual = activeTab === 'register' || (activeTab === 'targets' && expanded);
  const layout: ViewportLayout = dual ? splitLayout : activeTab === 'targets' ? 'pre' : 'board';

  const [firstMarker, setFirstMarker] = useState<PlanPoint>();
  const [pending, setPending] = useState<PlanPoint>();
  const [editPairIndex, setEditPairIndex] = useState<number>();
  const [selected, setSelected] = useState(-1);
  const [hoveredTarget, setHoveredTarget] = useState(-1);
  const [targetPage, setTargetPage] = useState(0);
  const focusSeqRef = useRef(0);
  const pendingExportFocusRef = useRef(false);
  const [focusPair, setFocusPair] = useState<{pre?: PlanViewerFocus; board?: PlanViewerFocus}>({});

  const [batch, setBatch] = useState('');
  const [originals, setOriginals] = useState(false);
  const [localMarkersOnly, setLocalMarkersOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{input: TargetPlan; data?: PlanProjection; error?: string}>();

  const [zoomPercent, setZoomPercent] = useState<{pre: number; board: number}>({pre: 100, board: 100});

  const cursorTextRef = useRef<HTMLSpanElement>(null);
  const languageRef = useRef(language);
  languageRef.current = language;
  const plateBoundsRef = useRef<number[]>();
  const preViewerRef = useRef<PlanViewerHandle>(null);
  const boardViewerRef = useRef<PlanViewerHandle>(null);

  const base = `/plans/${encodeURIComponent(id)}`;
  const {targets: records, pairs, raster} = draft;
  const targets = useMemo(() => records.map((row) => row.position), [records]);
  const count = useMemo(() => records.filter((row) => row.enabled).length, [records]);
  const grid = samplingSummary(draft.strategy, draft.gridDiameter, count);
  const diameter = grid ? draft.gridDiameter : draft.diameter;
  const [gridDiameterDraft, setGridDiameterDraft] = useState<number | null>(draft.gridDiameter);
  useEffect(() => {
    setGridDiameterDraft(draft.gridDiameter);
  }, [draft.gridDiameter]);
  const data = preview?.input === draft ? preview.data : undefined;
  const dirty = saved !== draft;
  const outside = useMemo(() => records.flatMap((row, i) => row.enabled && data?.valid[i] === false ? [i] : []), [records, data]);
  const warnings = useMemo(() => new Set([
    ...(data?.invalidRegions ?? []),
    ...(data?.clippedGrids ?? []),
    ...(data?.lowSpotGrids ?? []),
    ...(data?.overlaps ?? []),
  ]), [data]);
  const canExportCsv = Boolean(info.names.mis && data && count && !outside.length);
  const affineStats = useMemo(() => computeAffineResiduals(pairs), [pairs]);
  const showOverlay = overlayOpen && affineStats.valid && activeTab !== 'export';
  const isDualView = (layout === 'split' || layout === 'stacked') && !showOverlay;

  const change = useCallback((patch: Partial<TargetPlan>) => {
    setError('');
    dispatch(patch);
  }, []);

  const switchMode = useCallback((next: ActionMode) => {
    setFirstMarker(undefined);
    setPending(undefined);
    setEditPairIndex(undefined);
    setMode(next);
  }, []);

  const updateCursorText = useCallback((role: PlanRole, p: PlanPoint | null) => {
    const el = cursorTextRef.current;
    if (!el) return;
    el.textContent = p ? `${role === 'pre' ? 'Pre' : 'Plate'} (${p[0].toFixed(1)}, ${p[1].toFixed(1)}) px` : '—';
  }, []);

  const goTo = (tab: SidebarTab) => {
    if (busy || tab === activeTab) return;
    setActiveTab(tab);
    updateCursorText(tab === 'export' ? 'board' : 'pre', null);
    setHoveredTarget(-1);
    setExpanded(false);
    if (tab === 'export') {
      setOverlayOpen(false);
      const reviewIdx = resolveExportReviewIndex(records, selected);
      if (reviewIdx >= 0) {
        setSelected(reviewIdx);
        setTargetPage(Math.floor(reviewIdx / TARGET_PAGE_SIZE));
        const boardPt = data?.valid[reviewIdx] ? data.board[reviewIdx] : undefined;
        pendingExportFocusRef.current = !boardPt;
        setFocusPair(boardPt ? {board: {point: [...boardPt], seq: ++focusSeqRef.current}} : {});
      } else {
        pendingExportFocusRef.current = false;
        setFocusPair({});
      }
    } else {
      pendingExportFocusRef.current = false;
      setFocusPair({});
    }
    switchMode(tab === 'targets' && !records.length ? 'targets' : 'browse');
  };

  useEffect(() => {
    if (activeTab !== 'export' || !pendingExportFocusRef.current || !data) return;
    const reviewIdx = resolveExportReviewIndex(records, selected);
    if (reviewIdx >= 0 && data.valid[reviewIdx]) {
      pendingExportFocusRef.current = false;
      setSelected(reviewIdx);
      setTargetPage(Math.floor(reviewIdx / TARGET_PAGE_SIZE));
      setFocusPair({board: {point: [...data.board[reviewIdx]], seq: ++focusSeqRef.current}});
    }
  }, [activeTab, data, records, selected]);

  const undoRedo = useCallback((action: 'undo' | 'redo') => {
    if (busy || activeTab !== 'targets') return;
    dispatch(action);
    setSelected(-1);
    setHoveredTarget(-1);
    switchMode('browse');
  }, [activeTab, busy, switchMode]);

  const deleteTarget = useCallback((index: number) => {
    if (busy || !records[index]) return;
    change({targets: records.filter((_, i) => i !== index)});
    setSelected(selected === index ? -1 : selected > index ? selected - 1 : selected);
    switchMode('browse');
  }, [busy, records, selected, switchMode, change]);

  const runTask = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError('');
      try {
        await task();
      } catch (e) {
        setError(planError(e, languageRef.current));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const handleSave = useCallback(() => {
    if (busy || !dirty) return;
    void runTask(async () => {
      await apiFetch(base, {method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(draft)});
      setSaved(draft);
      onSaved?.(draft);
      msgApi.success(t.planning.savedNotice);
    });
  }, [base, busy, dirty, draft, msgApi, onSaved, runTask, t.planning.savedNotice]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
        return;
      }
      if (inInput || document.querySelector('.ant-modal-wrap:not([style*="display: none"])')) return;
      if (activeTab === 'targets' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoRedo(e.shiftKey ? 'redo' : 'undo');
      }
      if (activeTab === 'targets' && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        deleteTarget(selected);
      }
      if (e.key === 'Escape') {
        if (pending !== undefined || editPairIndex !== undefined) {
          switchMode('anchors');
        } else if (mode === 'move') {
          switchMode('browse');
        } else if (mode !== 'browse') {
          switchMode('browse');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editPairIndex, handleSave, mode, pending, switchMode, activeTab, deleteTarget, selected, undoRedo]);

  useEffect(() => {
    if (draft.pairs.length < 3) {
      setPreview(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await apiFetch<PlanProjection>(`${base}/project/preview`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify(draft),
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setPreview({input: draft, data: result});
      } catch (e) {
        if (!controller.signal.aborted) setPreview({input: draft, error: planError(e, languageRef.current)});
      }
    }, 140);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [base, draft]);

  const selectTargetIndex = useCallback((index: number) => {
    setSelected(index);
    if (index >= 0) {
      setTargetPage(Math.floor(index / TARGET_PAGE_SIZE));
    }
  }, []);

  const focusPoints = useCallback((prePt?: PlanPoint, boardPt?: PlanPoint) => {
    const seq = ++focusSeqRef.current;
    setFocusPair({
      pre: prePt ? {point: [...prePt], seq} : undefined,
      board: boardPt ? {point: [...boardPt], seq} : undefined,
    });
  }, []);

  const locateTarget = useCallback(
    (index: number) => {
      selectTargetIndex(index);
      const prePt = targets[index];
      const boardPt = data?.valid[index] ? data.board[index] : undefined;
      focusPoints(prePt, boardPt);
      switchMode('browse');
    },
    [data, focusPoints, selectTargetIndex, switchMode, targets],
  );

  const appendTargets = useCallback(
    (points: PlanPoint[]) => {
      if (points.length + targets.length > PLAN_MAX_TARGETS) throw new Error('limit');
      const nextTargets = [...records, ...newTargets(points, draft.nextId, group.trim())];
      change({targets: nextTargets, nextId: draft.nextId + points.length});
      selectTargetIndex(nextTargets.length - 1);
    },
    [change, selectTargetIndex, records, draft.nextId, group, targets.length],
  );

  const handlePick = (role: PlanRole, p: PlanPoint) => {
    if (busy) return;
    if (mode === 'markers') {
      if (role !== 'board') return;
      if (!firstMarker) setFirstMarker(p);
      else {
        switchMode('browse');
        runAutoAlign([firstMarker, p]);
      }
      return;
    }
    if (mode === 'browse') {
      const hitRadius = Math.max(10, 16 / Math.max(0.05, zoomPercent[role] / 100));
      if (role === 'pre') {
        const idx = findNearestPointIndex(targets, p, hitRadius);
        if (idx >= 0) {
          selectTargetIndex(idx);
          if (activeTab === 'register') goTo('targets');
        }
      } else if (data?.board.length) {
        const idx = findNearestPointIndex(data.board, p, hitRadius, (i) => activeTab !== 'export' || records[i].enabled);
        if (idx >= 0) {
          selectTargetIndex(idx);
          if (activeTab === 'register') goTo('targets');
        }
      }
      return;
    }

    if (mode === 'anchors') {
      if (role === 'pre') {
        setPending(p);
      } else if (!pending) {
        msgApi.info(t.planning.promptPairClickPreFirst);
      } else {
        if (editPairIndex === undefined && pairs.length >= PLAN_MAX_PAIRS) {
          setError(planError(new Error('limit'), language));
          return;
        }
        const updated = [...pairs];
        updated[editPairIndex ?? pairs.length] = [pending, p];
        change({pairs: updated});
        switchMode('anchors');
      }
      return;
    }

    if (role === 'pre' && mode === 'targets') {
      try {
        appendTargets([p]);
      } catch (e) {
        setError(planError(e, language));
      }
      return;
    }

    if (role === 'pre' && mode === 'move' && selected >= 0) {
      change({targets: records.map((v, i) => (i === selected ? {...v, position: p} : v))});
      switchMode('browse');
    }
  };

  const handleHover = (role: PlanRole, p: PlanPoint | null) => {
    updateCursorText(role, p);
    if (!p || mode !== 'browse') {
      if (hoveredTarget !== -1) setHoveredTarget(-1);
      return;
    }
    const hitRadius = Math.max(10, 16 / Math.max(0.05, zoomPercent[role] / 100));
    const list = role === 'pre' ? targets : data?.board ?? [];
    const idx = list.length ? findNearestPointIndex(list, p, hitRadius, (i) => activeTab !== 'export' || records[i].enabled) : -1;
    if (idx !== hoveredTarget) setHoveredTarget(idx);
  };

  const runAutoAlign = (centers?: PlanPair) => {
    const perform = () => {
      setAligning(true);
      setBusy(true);
      setError('');
      void (async () => {
        try {
          if (!centers && localMarkersOnly && !plateBoundsRef.current) throw new Error('markers');
          const matched = await apiFetch<PlanPair[]>(`${base}/markers`, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify(centers ? {centers} : localMarkersOnly ? plateBoundsRef.current : null),
          });
          change({pairs: matched});
          setManualPairOpen(false);
          switchMode('browse');
          msgApi.success(t.planning.autoAlignedNotice(matched.length));
        } catch (e) {
          setManualPairOpen(true);
          setError(planError(e, language));
        } finally {
          setAligning(false);
          setBusy(false);
        }
      })();
    };

    if (pairs.length > 0) {
      modalApi.confirm({
        title: t.planning.replaceLandmarksTitle,
        content: t.planning.replaceLandmarksDesc,
        okText: t.planning.replaceConfirm,
        cancelText: t.common.cancel,
        onOk: perform,
      });
    } else {
      perform();
    }
  };

  const applySplitRatioDom = useCallback((next: number) => {
    splitRatioRef.current = next;
    const el = viewportsRef.current;
    if (el) {
      el.style.setProperty('--plan-split-fr', `${next}fr`);
      el.style.setProperty('--plan-split-rest-fr', `${1 - next}fr`);
    }
    splitHandleRef.current?.setAttribute('aria-valuenow', String(Math.round(next * 100)));
  }, []);

  const flushSplitFromClientPos = useCallback((clientPos: number) => {
    const el = viewportsRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const isHorizontal = layout === 'split';
    const total = isHorizontal ? rect.width : rect.height;
    const start = isHorizontal ? rect.left : rect.top;
    const usable = Math.max(1, total - SPLIT_VIEWPORT_PADDING - SPLIT_HANDLE_WIDTH);
    const offset = clientPos - start - SPLIT_VIEWPORT_PADDING / 2 - SPLIT_HANDLE_WIDTH / 2;
    applySplitRatioDom(clampSplitRatio(offset / usable));
  }, [applySplitRatioDom, layout]);

  const scheduleSplitFromClientPos = useCallback((clientPos: number) => {
    splitPendingPosRef.current = clientPos;
    if (splitRafRef.current !== null) return;
    splitRafRef.current = window.requestAnimationFrame(() => {
      splitRafRef.current = null;
      const pendingPos = splitPendingPosRef.current;
      splitPendingPosRef.current = null;
      if (pendingPos !== null) flushSplitFromClientPos(pendingPos);
    });
  }, [flushSplitFromClientPos]);

  useEffect(() => {
    splitRatioRef.current = splitRatio;
  }, [splitRatio]);

  useEffect(() => () => {
    if (splitRafRef.current !== null) window.cancelAnimationFrame(splitRafRef.current);
  }, []);

  const handleSplitPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizingSplit(true);
    scheduleSplitFromClientPos(layout === 'split' ? e.clientX : e.clientY);
  }, [layout, scheduleSplitFromClientPos]);

  const handleSplitPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    scheduleSplitFromClientPos(layout === 'split' ? e.clientX : e.clientY);
  }, [layout, scheduleSplitFromClientPos]);

  const handleSplitPointerEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (splitRafRef.current !== null) {
      window.cancelAnimationFrame(splitRafRef.current);
      splitRafRef.current = null;
    }
    if (splitPendingPosRef.current !== null) {
      flushSplitFromClientPos(splitPendingPosRef.current);
      splitPendingPosRef.current = null;
    }
    setSplitRatio(splitRatioRef.current);
    setResizingSplit(false);
  }, [flushSplitFromClientPos]);

  const handleSplitKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.05;
    const decKey = layout === 'split' ? 'ArrowLeft' : 'ArrowUp';
    const incKey = layout === 'split' ? 'ArrowRight' : 'ArrowDown';
    if (e.key === decKey) {
      e.preventDefault();
      setSplitRatio((prev) => clampSplitRatio(prev - step));
    } else if (e.key === incKey) {
      e.preventDefault();
      setSplitRatio((prev) => clampSplitRatio(prev + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSplitRatio(SPLIT_RATIO_MIN);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSplitRatio(SPLIT_RATIO_MAX);
    } else if (e.key === 'Enter' || e.key === '0') {
      e.preventDefault();
      setSplitRatio(0.5);
    }
  }, [layout]);

  const handleExit = () => {
    if (busy) return;
    if (!dirty) {
      onExit();
      return;
    }
    modalApi.confirm({
      title: t.planning.discardUnsavedTitle,
      content: t.planning.discardUnsavedDesc,
      okText: t.planning.discardConfirm,
      okButtonProps: {danger: true},
      cancelText: t.common.cancel,
      onOk: onExit,
    });
  };

  const attachTemplate = (file: File) => {
    void runTask(async () => {
      const errorCode = validatePlanFile('mis', file);
      if (errorCode) throw new Error(errorCode);
      const body = await file.arrayBuffer();
      const attached = await apiFetch<PlanInfo>(`${base}/template?name=${encodeURIComponent(file.name)}`, {
        method: 'PUT', body, headers: {'X-Chunk-SHA256': await sha256Hex(body)},
      });
      onTemplate(attached);
      change({confirmed: false, raster: initialPlan(attached).raster});
      msgApi.success(t.planning.attachedNotice);
    });
  };

  const downloadExport = (kind: PlanExport) => {
    const templateName = info.names.mis;
    if (!templateName) return;
    void runTask(async () => {
      const response = await fetch(apiUrl(`${base}/project/${kind}`), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({...draft, confirmed: true}),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail || `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = buildPlanExportFilename(templateName, id, kind);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      msgApi.success(kind === 'samples' ? t.planning.gridSaved : kind === 'py' ? t.planning.pythonNotice : kind === 'csv' ? t.planning.exportedCsvNotice : t.planning.exportedMisNotice);
    });
  };

  const anchors = pairs.map((pair) => pair[0]);
  if (pending) anchors[editPairIndex ?? pairs.length] = pending;

  const failure = error || (preview?.input === draft ? preview.error : undefined);
  const promptText = mode === 'markers' ? (firstMarker ? t.planning.secondMarker : t.planning.firstMarker) :
    mode === 'anchors'
      ? pending
        ? t.planning.promptPairBoard
        : t.planning.promptPairPre
      : mode === 'move'
        ? t.planning.promptMoveTarget
        : mode === 'targets'
          ? t.planning.promptPickTargets
          : activeTab === 'export' ? t.planning.reviewHint : '';

  const totalTargetPages = Math.max(1, Math.ceil(targets.length / TARGET_PAGE_SIZE));
  const safePage = Math.min(targetPage, totalTargetPages - 1);
  const pageStart = safePage * TARGET_PAGE_SIZE;
  const pageEnd = Math.min(targets.length, pageStart + TARGET_PAGE_SIZE);
  const pagedTargets = targets.slice(pageStart, pageEnd);

  const rolesToRender: PlanRole[] =
    layout === 'pre' ? ['pre'] : layout === 'board' ? ['board'] : ['pre', 'board'];

  const validRaster = grid ? Number.isInteger(grid.step) : Boolean(raster);
  const canExportMis = canExportCsv && validRaster && Boolean(info.method && data?.regionsValid);

  const nextTab = activeTab === 'export' ? 'targets'
    : activeTab === 'targets' ? (pairs.length >= 3 && affineStats.valid ? 'export' : 'register')
    : 'targets';
  const registerBadge =
    pairs.length >= 3 && affineStats.valid ? (
      <Tag color="success">{pairs.length}</Tag>
    ) : (
      <Tag color={pairs.length > 0 ? 'warning' : 'default'}>{pairs.length}</Tag>
    );

  const targetsBadge = (
    <Tag color={outside.length > 0 ? 'error' : targets.length > 0 ? 'processing' : 'default'}>
      {count}
    </Tag>
  );

  const exportBadge = canExportMis ? (
    <Tag color="success">
      <CheckOutlined />
    </Tag>
  ) : canExportCsv ? (
    <Tag color="processing">CSV</Tag>
  ) : null;

  const layerTab = activeTab === 'export' ? 'export' : 'targets';
  const {ideal, exported} = layers[layerTab];
  const showMisLayers = !grid || activeTab === 'export';
  const changeLayer = (key: 'ideal' | 'exported', checked: boolean) => {
    setLayers((prev) => ({...prev, [layerTab]: {...prev[layerTab], [key]: checked}}));
  };
  const idealSize = grid ? gridAreaSize(grid.step, draft.gridArea) : draft.side === null ? raster : [draft.side, draft.side];
  const gridLayerToggles = grid && (
    <div className="plan-layers" aria-label={t.planning.layers}>
      <Checkbox checked={showSamples} onChange={(e) => setShowSamples(e.target.checked)}>{t.planning.plannedPoints}</Checkbox>
      <Checkbox checked={showBeam} onChange={(e) => setShowBeam(e.target.checked)}>{t.planning.spotLayer}</Checkbox>
      <Checkbox checked={showCoverage} onChange={(e) => setShowCoverage(e.target.checked)}>{t.planning.gridSpan}</Checkbox>
    </div>
  );
  const misLayerToggles = (
    <>
      <div className="plan-layers" aria-label={t.planning.layers}>
        <Checkbox checked={ideal} onChange={(e) => changeLayer('ideal', e.target.checked)}>
          <TranslatedText text={t.planning.legendIdealArea} />{idealSize && ` · ${idealSize[0]} × ${idealSize[1]} µm`}
        </Checkbox>
        <Checkbox checked={exported} onChange={(e) => changeLayer('exported', e.target.checked)}>
          <TranslatedText text={t.planning.legendExportArea} />
        </Checkbox>
      </div>
      <p className="plan-export-note"><TranslatedText text={idealSize ? t.planning.regionRounding : t.planning.noStep} /></p>
    </>
  );
  const gridSummaryControls = grid && (
    <>
      <div className="plan-kv-grid">
        <span>{t.planning.gridStep}</span><code>{grid.step} µm</code>
        <span>{t.planning.gridOverlap}</span><code>{draft.strategy === 'standard' ? 0 : 50}%</code>
        <span>{t.planning.gridSpan}</span><code>{grid.span} × {grid.span} µm</code>
        <span>{t.planning.plannedPoints}</span><code>{count} × 9 = {grid.total}</code>
      </div>
      {gridLayerToggles}
      <p className="plan-export-note">{t.planning.gridHint}</p>
    </>
  );
  const exportRegionControls = info.names.mis && (
    <>
      {gridLayerToggles}
      {(!grid || validRaster) && misLayerToggles}
    </>
  );

  const stepTabs = (
    <div className="plan-steps" role="tablist" aria-label={t.planning.tagline} onKeyDown={handleTabListKeyDown}>
      {(
        [
          {key: 'register', num: '01', label: t.planning.tabRegistration, badge: registerBadge},
          {key: 'targets', num: '02', label: t.planning.tabTargets, badge: targetsBadge},
          {key: 'export', num: '03', label: t.planning.tabExport, badge: exportBadge},
        ] as const
      ).map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          id={`plan-tab-${tab.key}`}
          aria-selected={activeTab === tab.key}
          aria-controls={`plan-panel-${tab.key}`}
          tabIndex={activeTab === tab.key ? 0 : -1}
          className={`plan-tab-btn${activeTab === tab.key ? ' is-active' : ''}`}
          disabled={busy || (tab.key === 'export' && (!count || pairs.length < 3 || !affineStats.valid))}
          onClick={() => goTo(tab.key)}
        >
          <span className="plan-tab-num">{tab.num}</span>
          <span className="plan-tab-label"><TranslatedText text={tab.label} /></span>
          {tab.badge}
        </button>
      ))}
    </div>
  );

  return (
    <div className="planning-editor-shell">
      {msgContextHolder}
      {modalContextHolder}
      <AppHeader
        className="app-header--planning"
        tagline={t.planning.tagline}
        projectTitle={info.names.pre}
        center={stepTabs}
        status={
          busy
            ? {label: t.planning.processingStatus, tone: 'processing'}
            : dirty
              ? {label: t.planning.unsavedStatus, tone: 'warning'}
              : undefined
        }
        onHome={handleExit}
        actions={
          <Button
            type="primary"
            icon={<Save size={14} />}
            disabled={busy || !dirty}
            onClick={handleSave}
          >
            <TranslatedText text={dirty ? t.planning.savePlan : t.planning.saved} />
          </Button>
        }
      />

      <div className="plan-workspace">
        <section className="plan-stage">
          {(promptText || pending || editPairIndex !== undefined || mode === 'move') && (
            <div className="plan-guidance-bar">
              <div className="plan-guidance-pill">
                {promptText && <span><TranslatedText text={promptText} /></span>}
              </div>
              {(pending || editPairIndex !== undefined || mode === 'move') && (
                <Button
                  size="small"
                  onClick={() => switchMode(mode === 'move' ? 'browse' : 'anchors')}
                >
                  <TranslatedText text={mode === 'move' ? t.common.cancel : t.planning.cancelPair} />
                </Button>
              )}
            </div>
          )}

          <div className="plan-canvas-row">
            <div role="toolbar" className="plan-tools" aria-label={t.planning.tabTargets}>
              {[
                {
                  label: t.planning.modeBrowse,
                  icon: <MousePointer />,
                  active: !overlayOpen && mode === 'browse',
                  run: () => {
                    setOverlayOpen(false);
                    switchMode('browse');
                  },
                },
                ...(activeTab === 'register' ? [
                  ...((manualPairOpen || (pairs.length >= 3 && !affineStats.valid))
                    ? [{label: t.planning.modePair, icon: <Crosshair />, active: !overlayOpen && mode === 'anchors', run: () => { setOverlayOpen(false); switchMode('anchors'); }}, 'sep' as const]
                    : []),
                  {
                    label: splitLayout === 'split' ? t.planning.layoutStacked : t.planning.layoutSideBySide,
                    icon: splitLayout === 'split' ? <Rows2 /> : <Columns2 />,
                    run: () => {
                      setOverlayOpen(false);
                      setSplitLayout((prev) => (prev === 'split' ? 'stacked' : 'split'));
                    },
                  },
                  {
                    label: t.planning.overlayPreview,
                    icon: <Layers />,
                    active: overlayOpen,
                    disabled: !affineStats.valid,
                    run: () => setOverlayOpen((prev) => !prev),
                  },
                ] : activeTab === 'targets' ? [
                  {label: t.planning.modePickTargets, icon: <Plus />, active: !overlayOpen && mode === 'targets', run: () => { setOverlayOpen(false); switchMode('targets'); }},
                  {label: t.planning.moveTarget, icon: <Move />, active: !overlayOpen && mode === 'move', disabled: selected < 0, run: () => { setOverlayOpen(false); switchMode('move'); }},
                  {label: t.planning.deleteTarget, icon: <Trash2 />, disabled: selected < 0, run: () => deleteTarget(selected)},
                  'sep' as const,
                  {label: t.planning.undoEdit, icon: <Undo2 />, disabled: !history.past.length, run: () => undoRedo('undo')},
                  {label: t.planning.redoEdit, icon: <Redo2 />, disabled: !history.future.length, run: () => undoRedo('redo')},
                  {
                    label: expanded ? t.planning.hideBoard : t.planning.showBoard,
                    icon: splitLayout === 'stacked'
                      ? (expanded ? <PanelBottomClose /> : <PanelBottomOpen />)
                      : (expanded ? <PanelRightClose /> : <PanelRightOpen />),
                    active: !overlayOpen && expanded,
                    run: () => {
                      setOverlayOpen(false);
                      setExpanded(!expanded);
                    },
                  },
                  ...(expanded ? [{
                    label: splitLayout === 'split' ? t.planning.layoutStacked : t.planning.layoutSideBySide,
                    icon: splitLayout === 'split' ? <Rows2 /> : <Columns2 />,
                    run: () => {
                      setOverlayOpen(false);
                      setSplitLayout((prev) => (prev === 'split' ? 'stacked' : 'split'));
                    },
                  }] : []),
                  {
                    label: t.planning.overlayPreview,
                    icon: <Layers />,
                    active: overlayOpen,
                    disabled: !affineStats.valid,
                    run: () => setOverlayOpen((prev) => !prev),
                  },
                ] : [
                  'sep' as const,
                  {label: t.planning.zoomIn, icon: <ZoomIn />, run: () => boardViewerRef.current?.zoomIn()},
                  {label: t.planning.zoomOut, icon: <ZoomOut />, run: () => boardViewerRef.current?.zoomOut()},
                  {label: t.planning.fitView, icon: <Maximize2 />, run: () => boardViewerRef.current?.fit()},
                ]),
              ].map((tool, i) => tool === 'sep' ? (
                <div key={`sep-${i}`} className="plan-tools-sep" role="separator" />
              ) : (
                <Tooltip key={tool.label} title={tool.label} placement="right">
                  <button aria-label={tool.label} aria-pressed={tool.active} disabled={busy || tool.disabled}
                    onClick={tool.run}>{tool.icon}</button>
                </Tooltip>
              ))}
            </div>
          <div
            ref={viewportsRef}
            className={`plan-viewports layout-${showOverlay ? 'pre' : layout}${resizingSplit ? ' is-resizing' : ''}`}
            style={
              isDualView
                ? ({
                    '--plan-split-fr': `${splitRatio}fr`,
                    '--plan-split-rest-fr': `${1 - splitRatio}fr`,
                  } as CSSProperties)
                : undefined
            }
          >
            {showOverlay ? (
              <PlanOverlayView
                id={id}
                info={info}
                pairs={pairs}
                onClose={() => setOverlayOpen(false)}
              />
            ) : rolesToRender.map((role, roleIdx) => {
              const isBoard = role === 'board';
              const viewerRef = isBoard ? boardViewerRef : preViewerRef;
              return (
                <Fragment key={role}>
                {isDualView && roleIdx === 1 && (
                  <div
                    ref={splitHandleRef}
                    role="separator"
                    aria-orientation={layout === 'split' ? 'vertical' : 'horizontal'}
                    aria-label={t.planning.resizePanes}
                    aria-valuemin={Math.round(SPLIT_RATIO_MIN * 100)}
                    aria-valuemax={Math.round(SPLIT_RATIO_MAX * 100)}
                    aria-valuenow={Math.round(splitRatio * 100)}
                    tabIndex={0}
                    title={t.planning.resizePanes}
                    className={`plan-split-handle plan-split-handle--${layout === 'split' ? 'vertical' : 'horizontal'}${resizingSplit ? ' is-dragging' : ''}`}
                    onPointerDown={handleSplitPointerDown}
                    onPointerMove={handleSplitPointerMove}
                    onPointerUp={handleSplitPointerEnd}
                    onPointerCancel={handleSplitPointerEnd}
                    onDoubleClick={() => setSplitRatio(0.5)}
                    onKeyDown={handleSplitKeyDown}
                  />
                )}
                <section className="plan-viewport-card">
                  <header className="plan-viewport-head">
                    <div className="plan-viewport-title">
                      <strong>
                        <TranslatedText text={isBoard ? t.planning.boardTitle : t.planning.micrographTitle} />
                      </strong>
                      <span className="plan-viewport-filename" title={info.names[role]}>
                        {info.names[role]}
                      </span>
                    </div>
                    <div className="plan-viewport-actions">
                      <small className="plan-viewport-dims">
                        {info[role][0].toLocaleString()} × {info[role][1].toLocaleString()} px
                      </small>
                      <Tooltip title={t.planning.zoomOut}>
                        <button
                          type="button"
                          className="plan-vp-btn"
                          onClick={() => viewerRef.current?.zoomOut()}
                          aria-label={t.planning.zoomOut}
                        >
                          <ZoomOut size={13} />
                        </button>
                      </Tooltip>
                      <Tooltip title={t.planning.zoomIn}>
                        <button
                          type="button"
                          className="plan-vp-btn"
                          onClick={() => viewerRef.current?.zoomIn()}
                          aria-label={t.planning.zoomIn}
                        >
                          <ZoomIn size={13} />
                        </button>
                      </Tooltip>
                      <Tooltip title={t.planning.fitView}>
                        <button
                          type="button"
                          className="plan-vp-btn"
                          onClick={() => viewerRef.current?.fit()}
                          aria-label={t.planning.fitView}
                        >
                          <Maximize2 size={13} />
                        </button>
                      </Tooltip>
                    </div>
                  </header>

                  <div className="plan-viewport-body">
                    <PlanViewer
                      ref={viewerRef}
                      id={id}
                      info={info}
                      role={role}
                      anchors={isBoard && firstMarker ? [firstMarker] : activeTab !== 'register' && !showAnchors ? [] : isBoard ? pairs.map((pair) => pair[1]) : anchors}
                      records={records}
                      warnings={warnings}
                      review={activeTab === 'export'}
                      targets={isBoard ? data?.board ?? [] : targets}
                      valid={data?.valid}
                      sampleOffsets={data?.sampleOffsets?.[role]}
                      showSamples={showSamples}
                      footprint={showBeam && diameter ? data?.footprints?.[isBoard ? 1 : 0] : undefined}
                      coverageOffsets={showCoverage ? data?.coverageOffsets?.[role] : undefined}
                      idealOffsets={showMisLayers && ideal ? data?.idealOffsets?.[role] : undefined}
                      exportRegions={showMisLayers && exported ? (isBoard ? data?.polygons : data?.prePolygons) : undefined}
                      originals={isBoard && ((activeTab !== 'export' && originals) || draft.append) ? info.outlines : undefined}
                      selected={selected}
                      hoveredTarget={hoveredTarget}
                      editingAnchorIndex={editPairIndex}
                      focus={isBoard ? focusPair.board : focusPair.pre}
                      cursorMode={mode === 'markers' ? 'anchors' : mode}
                      onPick={(p) => handlePick(role, p)}
                      onHover={(p) => handleHover(role, p)}
                      onZoomChange={(z) => setZoomPercent((prev) => (prev[role] === z ? prev : {...prev, [role]: z}))}
                      onWindow={
                        isBoard
                          ? (rect) => {
                              plateBoundsRef.current = rect;
                            }
                          : undefined
                      }
                    />
                  </div>
                </section>
                </Fragment>
              );
            })}
          </div>

          </div>
          <footer className="plan-stage-footer">
            <div className="plan-legend-items">
              {(activeTab === 'register' || showAnchors) && (
                <span><i className="legend-swatch swatch-anchor" /><TranslatedText text={t.planning.legendLandmark} /></span>
              )}
              {rolesToRender.includes('board') && (
                <span><i className="legend-swatch swatch-teach" /><TranslatedText text={t.planning.legendTeach} /></span>
              )}
              {(targets.length > 0 || activeTab !== 'register') && (
                <span><i className="legend-swatch swatch-target" /><TranslatedText text={t.planning.legendTarget} /></span>
              )}
              {grid && showSamples && targets.length > 0 && (
                <span><i className="legend-swatch swatch-sample" />{t.planning.plannedPoints}</span>
              )}
              {info.names.mis && diameter && showBeam && (targets.length > 0 || activeTab !== 'register') && (
                <span><i className="legend-swatch swatch-spot" />{t.planning.spotLayer}</span>
              )}
              {grid && showCoverage && (
                <span><i className="legend-swatch swatch-coverage" />{t.planning.gridSpan}</span>
              )}
              {showMisLayers && info.names.mis && ideal && (
                <span><i className="legend-swatch swatch-ideal" /><TranslatedText text={t.planning.legendIdealArea} /></span>
              )}
              {showMisLayers && info.names.mis && exported && (
                <span><i className="legend-swatch swatch-export" /><TranslatedText text={t.planning.legendExportArea} /></span>
              )}
              {info.areaCount > 0 && rolesToRender.includes('board') && ((activeTab !== 'export' && originals) || draft.append) && (
                <span><i className="legend-swatch swatch-original" /><TranslatedText text={t.planning.legendOriginalArea} /></span>
              )}
            </div>
            <div className="plan-telemetry">
              <span>
                <TranslatedText text={t.planning.cursorLabel} />: <span ref={cursorTextRef}>—</span>
              </span>
              <span>
                <TranslatedText text={t.planning.zoomLabel} />: {rolesToRender.map((r) => `${r === 'pre' ? 'Pre' : 'Plate'} ${zoomPercent[r]}%`).join(' · ')}
              </span>
            </div>
          </footer>

          {failure && (
            <Alert
              className="plan-stage-alert"
              type="error"
              showIcon
              closable
              onClose={() => setError('')}
              message={failure}
            />
          )}
        </section>

        <aside className="plan-sidebar" aria-label={t.planning.tagline}>
          <div
            className="plan-sidebar-body"
            key={activeTab}
            role="tabpanel"
            id={`plan-panel-${activeTab}`}
            aria-labelledby={`plan-tab-${activeTab}`}
          >
            {activeTab === 'register' && (
              <div className="plan-tab-pane">
                {!info.names.mis && <TemplateUpload busy={busy} onFile={attachTemplate} />}
                {pairs.length >= 3 && !affineStats.valid ? (
                  <Alert type="error" showIcon message={<TranslatedText text={t.planning.pairsDegenerate} />} />
                ) : (
                  <div className="plan-pair-summary">
                    <span>
                      <TranslatedText
                        text={affineStats.valid
                          ? t.planning.pairsQualityOk(pairs.length, affineStats.rmsPx.toFixed(2))
                          : t.planning.pairsProgress(pairs.length)}
                      />
                    </span>
                    <InfoHint
                      content={t.planning.pairsNeedThree}
                      label={t.planning.pairsNeedThree}
                      placement="left"
                    />
                  </div>
                )}

                {(editPairIndex !== undefined || pending) && (
                  <div className="plan-inline-banner">
                    <span>
                      {editPairIndex !== undefined && !pending
                        ? <TranslatedText text={t.planning.rePairBanner(editPairIndex)} />
                        : pending
                          ? <TranslatedText text={t.planning.pendingPairBanner(pending[0].toFixed(1), pending[1].toFixed(1))} />
                          : null}
                    </span>
                    <Button size="small" onClick={() => switchMode('anchors')}>
                      <TranslatedText text={t.planning.cancelPair} />
                    </Button>
                  </div>
                )}

                <div className="plan-section-card">
                  {aligning ? (
                    <GeneratingLoader label={t.planning.autoAligning} />
                  ) : (
                    <Button
                      block
                      icon={<Sparkles size={14} />}
                      type={pairs.length < 3 || !affineStats.valid ? 'primary' : 'default'}
                      disabled={busy}
                      onClick={() => runAutoAlign()}
                    >
                      <TranslatedText text={t.planning.autoAlign} />
                    </Button>
                  )}
                  {info.areaCount > 0 && (
                    <Checkbox
                      checked={originals || draft.append}
                      disabled={busy || draft.append}
                      onChange={(e) => setOriginals(e.target.checked)}
                    >
                      <TranslatedText text={t.planning.showOriginalAreas(info.outlines.length, info.areaCount)} />
                    </Checkbox>
                  )}
                </div>

                {(manualPairOpen || (pairs.length >= 3 && !affineStats.valid)) && (
                  <div className="plan-section-card">
                    <div className="plan-card-title">
                      <TranslatedText text={t.planning.manualFallbackTitle} />
                    </div>
                    <Button
                      block
                      icon={<Crosshair size={14} />}
                      className={mode === 'anchors' ? 'plan-btn-active' : undefined}
                      aria-pressed={mode === 'anchors'}
                      disabled={busy}
                      onClick={() => switchMode(mode === 'anchors' ? 'browse' : 'anchors')}
                    >
                      <TranslatedText text={t.planning.modePair} />
                    </Button>
                    <Button
                      block
                      disabled={busy}
                      type={mode === 'markers' ? 'primary' : 'default'}
                      onClick={() => switchMode(mode === 'markers' ? 'browse' : 'markers')}
                    >
                      <TranslatedText text={mode === 'markers' ? t.common.cancel : t.planning.pickMarkers} />
                    </Button>
                    <Checkbox
                      checked={localMarkersOnly}
                      disabled={busy}
                      onChange={(e) => setLocalMarkersOnly(e.target.checked)}
                    >
                      <TranslatedText text={t.planning.useCurrentPlateView} />
                    </Checkbox>
                  </div>
                )}

                {pairs.length === 0 ? (
                  <div className="plan-empty-box">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        <div className="plan-empty-copy">
                          <strong><TranslatedText text={t.planning.pairsEmptyTitle} /></strong>
                          <span><TranslatedText text={t.planning.pairsEmptyDesc} /></span>
                        </div>
                      }
                    />
                  </div>
                ) : (
                  <div className="plan-item-list">
                    {pairs.map((pair, i) => {
                      const residual = affineStats.valid ? affineStats.residuals[i] : null;
                      const isEditing = editPairIndex === i;
                      return (
                        <div key={i} className={`plan-list-row${isEditing ? ' is-editing' : ''}`}>
                          <div className="plan-list-row-main">
                            <div className="plan-list-row-title">
                              <Tag className="plan-anchor-tag">A{i + 1}</Tag>
                              {residual !== null && (
                                <span className={`plan-residual${residual > 6 ? ' is-high' : ''}`}>
                                  <TranslatedText text={t.planning.residualLabel(residual.toFixed(2))} />
                                </span>
                              )}
                            </div>
                            <div className="plan-list-coords">
                              <span>Pre</span>
                              <code>{formatPoint(pair[0], 1)}</code>
                              <span>Plate</span>
                              <code>{formatPoint(pair[1], 1)}</code>
                            </div>
                          </div>
                          <div className="plan-list-row-actions">
                            <Tooltip title={t.planning.locatePair}>
                              <Button
                                size="small"
                                type="text"
                                icon={<AimOutlined />}
                                onClick={() => focusPoints(pair[0], pair[1])}
                              />
                            </Tooltip>
                            {(manualPairOpen || (pairs.length >= 3 && !affineStats.valid)) && (
                              <>
                                <Tooltip title={t.planning.rePair}>
                                  <Button
                                    size="small"
                                    type="text"
                                    icon={<RotateCcw size={13} />}
                                    disabled={busy}
                                    onClick={() => {
                                      switchMode('anchors');
                                      setEditPairIndex(i);
                                      focusPoints(pair[0], pair[1]);
                                    }}
                                  />
                                </Tooltip>
                                <Tooltip title={t.planning.deletePair}>
                                  <Button
                                    size="small"
                                    type="text"
                                    danger
                                    icon={<Trash2 size={13} />}
                                    aria-label={`${t.planning.deletePair} ${i + 1}`}
                                    disabled={busy}
                                    onClick={() => {
                                      switchMode('anchors');
                                      change({pairs: pairs.filter((_, j) => i !== j)});
                                    }}
                                  />
                                </Tooltip>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'targets' && (
              <div className="plan-tab-pane">
                {!info.names.mis && <Alert type="info" message={<TranslatedText text={t.planning.pixelOnly} />} />}
                <div className="plan-section-card">
                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.groupForNew} /></span>
                    <Input
                      size="small"
                      maxLength={48}
                      value={group}
                      placeholder={t.planning.targetGroup}
                      aria-label={t.planning.groupForNew}
                      onChange={(e) => setGroup(e.target.value)}
                    />
                  </div>
                  <div className="plan-field-row">
                    <span>{t.planning.samplingMode}</span>
                    <Select<TargetPlan['strategy']> size="small" aria-label={t.planning.samplingMode}
                      disabled={busy || !info.names.mis} value={draft.strategy}
                      options={(['single', 'standard', 'overlap'] as const).map((value) => ({value, label: t.planning[value]}))}
                      onChange={(strategy) => change({strategy, gridArea: null})} />
                  </div>
                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.beamDiameterLabel} /></span>
                    <InputNumber<number>
                      size="small"
                      min={0.01}
                      max={100000}
                      placeholder="µm"
                      disabled={busy || !info.names.mis}
                      value={grid ? gridDiameterDraft : draft.diameter}
                      onBlur={() => {
                        if (grid) setGridDiameterDraft(draft.gridDiameter);
                      }}
                      onChange={(value) => {
                        if (!grid) {
                          change({diameter: value});
                          return;
                        }
                        setGridDiameterDraft(value);
                        if (validPositiveRange(value, 0.01, 100000)) {
                          change({gridDiameter: value});
                        }
                      }}
                    />
                  </div>
                  {grid && !validRaster && (
                    <Alert type="info" showIcon message={t.planning.gridFractionHint} />
                  )}
                  <hr className="plan-divider" />
                  <div className="plan-layers" aria-label={t.planning.layers}>
                    <Checkbox checked={showAnchors} onChange={(e) => setShowAnchors(e.target.checked)}><TranslatedText text={t.planning.legendLandmark} /></Checkbox>
                    {!grid && <Checkbox disabled={!info.names.mis || !draft.diameter} checked={Boolean(draft.diameter) && showBeam}
                      onChange={(e) => setShowBeam(e.target.checked)}><TranslatedText text={t.planning.spotLayer} /></Checkbox>}
                  </div>
                  {info.names.mis && (grid ? gridSummaryControls : misLayerToggles)}
                </div>
                {data && data.overlaps.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    message={<><TranslatedText text={grid ? t.planning.gridConflicts : t.planning.beamConflicts} /> · {data.overlaps.length}</>}
                    action={
                      <Button size="small" onClick={() => locateTarget(data.overlaps[(data.overlaps.indexOf(selected) + 1) % data.overlaps.length])}>
                        <TranslatedText text={t.planning.locateTarget} /> →
                      </Button>
                    }
                  />
                )}
                {outside.length > 0 && (
                  <Alert
                    type="error"
                    showIcon
                    message={<><TranslatedText text={grid ? t.planning.gridBounds : t.planning.targetsOutOfBounds} /> · {outside.length}</>}
                    action={
                      <Button size="small" danger onClick={() => locateTarget(outside[(outside.indexOf(selected) + 1) % outside.length])}>
                        <TranslatedText text={t.planning.locateTarget} /> →
                      </Button>
                    }
                  />
                )}

                <div className="plan-section-card plan-collapse-card">
                  <Collapse
                    ghost
                    size="small"
                    items={[
                      {
                        key: 'batch',
                        label: <TranslatedText text={t.planning.batchPasteTitle} />,
                        children: (
                          <div className="plan-batch-box">
                            <Input.TextArea
                              rows={4}
                              value={batch}
                              disabled={busy}
                              onChange={(e) => setBatch(e.target.value)}
                              placeholder={t.planning.batchPastePlaceholder}
                            />
                            <Button
                              size="small"
                              type="primary"
                              disabled={busy || !batch.trim()}
                              onClick={() => {
                                try {
                                  const parsed = parseTargets(batch, info.pre, targets.length);
                                  appendTargets(parsed);
                                  setBatch('');
                                  switchMode('browse');
                                  msgApi.success(t.planning.batchAddedNotice(parsed.length));
                                } catch (e) {
                                  setError(planError(e, language));
                                }
                              }}
                            >
                              <TranslatedText text={t.planning.batchAddTargets} />
                            </Button>
                          </div>
                        ),
                      },
                    ]}
                  />
                </div>

                {selected >= 0 && targets[selected] && (
                  <div className="plan-selected-card">
                    <div className="plan-selected-head">
                      <strong><TranslatedText text={t.planning.targetSelectedLabel(records[selected].id - 1)} /></strong>
                      <div className="plan-list-row-actions">
                        <Button
                          size="small"
                          icon={<AimOutlined />}
                          onClick={() => locateTarget(selected)}
                        >
                          <TranslatedText text={t.planning.locateTarget} />
                        </Button>
                        <Button
                          size="small"
                          icon={<Move size={13} />}
                          disabled={busy}
                          onClick={() => switchMode('move')}
                        >
                          <TranslatedText text={t.planning.moveTarget} />
                        </Button>
                        <Button
                          size="small"
                          danger
                          icon={<Trash2 size={13} />}
                          aria-label={`${t.planning.deleteTarget} #${records[selected].id}`}
                          disabled={busy}
                          onClick={() => deleteTarget(selected)}
                        />
                      </div>
                    </div>
                    <div className="plan-action-row">
                      {(['name', 'group'] as const).map((field) => (
                        <Input key={field} size="small" maxLength={field === 'name' ? 80 : 48}
                          aria-label={field === 'name' ? t.planning.targetName : t.planning.targetGroup}
                          placeholder={field === 'name' ? t.planning.targetName : t.planning.targetGroup}
                          value={records[selected][field]} disabled={busy}
                          onChange={(e) => change({targets: records.map((row, i) => i === selected ? {...row, [field]: e.target.value} : row)})} />
                      ))}
                    </div>
                    <Checkbox checked={records[selected].enabled} disabled={busy}
                      onChange={(e) => change({targets: records.map((row, i) => i === selected ? {...row, enabled: e.target.checked} : row)})}>
                      <TranslatedText text={t.planning.includeTarget} />
                    </Checkbox>
                    {records[selected].group && <Checkbox disabled={busy}
                      checked={records.every((row) => row.group !== records[selected].group || row.enabled)}
                      onChange={(e) => change({targets: records.map((row) => row.group === records[selected].group ? {...row, enabled: e.target.checked} : row)})}>
                      <TranslatedText text={t.planning.editGroup} /> · {records[selected].group}
                    </Checkbox>}
                    <div className="plan-kv-grid">
                      <span>Pre (px)</span>
                      <code>{formatPoint(targets[selected], 2)}</code>
                      <span><TranslatedText text={t.planning.plateCoordsLabel} /></span>
                      <code>{formatPoint(data?.board[selected], 2)}</code>
                      <span><TranslatedText text={t.planning.stageCoordsLabel} /></span>
                      <code>{formatPoint(data?.stage[selected], 2)}</code>
                    </div>
                  </div>
                )}

                {targets.length === 0 ? (
                  <div className="plan-empty-box">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        <div className="plan-empty-copy">
                          <strong><TranslatedText text={t.planning.targetsEmptyTitle} /></strong>
                          <span><TranslatedText text={t.planning.targetsEmptyDesc} /></span>
                        </div>
                      }
                    />
                  </div>
                ) : (
                  <>
                    <div className="plan-list-toolbar">
                      <span className="plan-page-info">
                        <TranslatedText text={t.planning.targetPageInfo(pageStart + 1, pageEnd, targets.length)} />
                      </span>
                      <div className="plan-list-toolbar-right">
                        {totalTargetPages > 1 && (
                          <div className="plan-pager">
                            <Button
                              size="small"
                              icon={<LeftOutlined />}
                              disabled={safePage === 0}
                              onClick={() => setTargetPage(Math.max(0, safePage - 1))}
                            />
                            <span className="plan-page-num">
                              {safePage + 1}/{totalTargetPages}
                            </span>
                            <Button
                              size="small"
                              icon={<RightOutlined />}
                              disabled={safePage >= totalTargetPages - 1}
                              onClick={() => setTargetPage(Math.min(totalTargetPages - 1, safePage + 1))}
                            />
                          </div>
                        )}
                        <Button
                          size="small"
                          type="text"
                          danger
                          disabled={busy}
                          onClick={() => {
                            modalApi.confirm({
                              title: t.planning.clearTargetsTitle,
                              okText: t.planning.clearTargetsConfirm,
                              okButtonProps: {danger: true},
                              cancelText: t.common.cancel,
                              onOk: () => {
                                switchMode('browse');
                                change({targets: []});
                                selectTargetIndex(-1);
                              },
                            });
                          }}
                        >
                          <TranslatedText text={t.planning.clearAllTargets} />
                        </Button>
                      </div>
                    </div>

                    <div className="plan-item-list">
                      {pagedTargets.map((p, offset) => {
                        const idx = pageStart + offset;
                        const isSelected = idx === selected;
                        const isInvalid = records[idx].enabled && (data?.valid[idx] === false || warnings.has(idx));
                        return (
                          <div
                            key={records[idx].id}
                            role="button"
                            tabIndex={0}
                            className={`plan-list-row is-clickable${isSelected ? ' is-selected' : ''}${isInvalid ? ' is-invalid' : ''}`}
                            onClick={() => locateTarget(idx)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                locateTarget(idx);
                              }
                            }}
                          >
                            <div className="plan-list-row-main">
                              <div className="plan-list-row-title">
                                <Tag className="plan-target-tag">#{records[idx].id}</Tag>
                                {!records[idx].enabled && <Tag><TranslatedText text={t.planning.excluded} /></Tag>}
                                {isInvalid && <strong>!</strong>}
                                <span className="plan-target-coords">{formatPoint(p, 1)} px</span>
                              </div>
                              <small>{[records[idx].name, records[idx].group].filter(Boolean).join(' · ')}</small>
                            </div>
                            <div className="plan-list-row-actions">
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<Trash2 size={13} />}
                                aria-label={`${t.planning.deleteTarget} #${records[idx].id}`}
                                disabled={busy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteTarget(idx);
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {activeTab === 'export' && (
              info.names.mis ? (
                <div className="plan-tab-pane">
                  <SequenceOutput info={info} draft={draft} data={data} selected={selected} outside={outside}
                    locateTarget={locateTarget} onSetBeam={() => goTo('targets')} busy={busy} change={change} downloadExport={downloadExport}
                    regionControls={exportRegionControls} canExportCsv={canExportCsv} canExportMis={canExportMis} />
                </div>
              ) : <TemplateUpload busy={busy} onFile={attachTemplate} />
            )}
          </div>
          <div className="plan-step-action">
            {activeTab === 'export' && info.names.mis ? (
              <>
                {!canExportMis && (
                  <p className="plan-step-hint">
                    <TranslatedText
                      text={
                        outside.length > 0
                          ? (grid ? t.planning.gridBounds : t.planning.targetsOutOfBounds)
                          : !info.method
                            ? t.planning.methodMissing
                            : !validRaster
                              ? (grid ? t.planning.gridFraction : t.planning.noStep)
                              : data && !data.regionsValid
                                ? t.planning.regionsInvalidWarning
                                : ''
                      }
                    />
                  </p>
                )}
                <div className="plan-step-action-row">
                  <Button disabled={busy} onClick={() => goTo('targets')}>
                    <TranslatedText text={t.planning.backTargets} />
                  </Button>
                  <Button
                    type="primary"
                    icon={<FileCode2 size={15} />}
                    disabled={busy || !canExportMis}
                    onClick={() => downloadExport('mis')}
                  >
                    <TranslatedText text={t.planning.saveMisDraft} />
                  </Button>
                </div>
              </>
            ) : (
              <Button block type={activeTab === 'export' ? 'default' : 'primary'}
                disabled={busy || (activeTab === 'register' && !data) || (activeTab === 'targets' && (!count || (nextTab === 'export' && !data)))}
                onClick={() => goTo(nextTab)}>
                <TranslatedText
                  text={
                    activeTab === 'export' ? t.planning.backTargets : nextTab === 'register' ? t.planning.nextPair
                      : nextTab === 'targets' ? t.planning.nextTargets : t.planning.nextExport
                  }
                />
              </Button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
