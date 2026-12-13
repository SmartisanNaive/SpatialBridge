import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Modal,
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
  Crosshair,
  Download,
  FileCode2,
  FileSpreadsheet,
  Maximize2,
  MousePointer,
  Move,
  Plus,
  RotateCcw,
  Rows2,
  Save,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {apiFetch, apiUrl} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import {
  PLAN_MAX_PAIRS,
  PLAN_MAX_TARGETS,
  buildPlanExportFilename,
  computeAffineResiduals,
  findNearestPointIndex,
  formatPoint,
  isBoardFilenameMismatch,
  parseTargets,
  planError,
  sanitizeAreaPrefix,
} from '../planning';
import type {PlanInfo, PlanPair, PlanPoint, PlanProjection, PlanRole, TargetPlan} from '../types';
import {AppHeader} from './AppHeader';
import PlanViewer, {type PlanViewerFocus, type PlanViewerHandle} from './PlanViewer';

interface Props {
  id: string;
  info: PlanInfo;
  plan?: TargetPlan | null;
  onSaved?: (plan: TargetPlan) => void;
  onExit: () => void;
}

type ActionMode = 'browse' | 'anchors' | 'targets' | 'move';
type SidebarTab = 'register' | 'targets' | 'export';
type ViewportLayout = 'split' | 'stacked' | 'pre' | 'board';

const JSON_HEADERS = {'Content-Type': 'application/json'};
const TARGET_PAGE_SIZE = 50;

function initialPlan(info: PlanInfo): TargetPlan {
  const raster = info.raster?.split(',').map(Number);
  return {
    pairs: [],
    targets: [],
    side: null,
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

export default function PlanningEditor({id, info, plan, onSaved, onExit}: Props) {
  const {t, language} = useI18n();
  const [msgApi, msgContextHolder] = message.useMessage();
  const [modalApi, modalContextHolder] = Modal.useModal();

  const [draft, setDraft] = useState<TargetPlan>(() => plan ?? initialPlan(info));
  const [saved, setSaved] = useState<TargetPlan>(draft);
  const [activeTab, setActiveTab] = useState<SidebarTab>(() =>
    (plan?.pairs.length ?? 0) >= 3 ? 'targets' : 'register',
  );
  const [mode, setMode] = useState<ActionMode>(() => ((plan?.pairs.length ?? 0) > 0 ? 'browse' : 'anchors'));
  const [layout, setLayout] = useState<ViewportLayout>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024 ? 'split' : 'stacked',
  );

  const [pending, setPending] = useState<PlanPoint>();
  const [editPairIndex, setEditPairIndex] = useState<number>();
  const [selected, setSelected] = useState(-1);
  const [hoveredTarget, setHoveredTarget] = useState(-1);
  const [targetPage, setTargetPage] = useState(0);
  const focusSeqRef = useRef(0);
  const [focusPair, setFocusPair] = useState<{pre?: PlanViewerFocus; board?: PlanViewerFocus}>({});

  const [batch, setBatch] = useState('');
  const [prefixInput, setPrefixInput] = useState(draft.prefix);
  const [rasterDraft, setRasterDraft] = useState<[number | null, number | null]>(() =>
    draft.raster ? [draft.raster[0], draft.raster[1]] : [null, null],
  );
  const [originals, setOriginals] = useState(false);
  const [localMarkersOnly, setLocalMarkersOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{input: TargetPlan; data?: PlanProjection; error?: string}>();

  const [cursorCoords, setCursorCoords] = useState<{role: PlanRole; point: PlanPoint} | null>(null);
  const [zoomPercent, setZoomPercent] = useState<{pre: number; board: number}>({pre: 100, board: 100});

  const plateBoundsRef = useRef<number[]>();
  const preViewerRef = useRef<PlanViewerHandle>(null);
  const boardViewerRef = useRef<PlanViewerHandle>(null);

  const base = `/plans/${encodeURIComponent(id)}`;
  const {targets, pairs, raster} = draft;
  const data = preview?.input === draft ? preview.data : undefined;
  const dirty = saved !== draft;
  const canExportCsv = Boolean(data && targets.length > 0 && data.valid.every(Boolean) && draft.confirmed);
  const mismatch = useMemo(
    () => isBoardFilenameMismatch(info.image, info.names.board),
    [info.image, info.names.board],
  );
  const affineStats = useMemo(() => computeAffineResiduals(pairs), [pairs]);

  const change = useCallback((patch: Partial<TargetPlan>) => {
    setError('');
    setDraft((prev) => ({
      ...prev,
      ...patch,
      confirmed: patch.pairs ? false : patch.confirmed ?? prev.confirmed,
    }));
  }, []);

  const switchMode = useCallback((next: ActionMode) => {
    setPending(undefined);
    setEditPairIndex(undefined);
    setMode(next);
  }, []);

  const runTask = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError('');
      try {
        await task();
      } catch (e) {
        setError(planError(e, language));
      } finally {
        setBusy(false);
      }
    },
    [language],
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
      if (inInput) return;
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
  }, [editPairIndex, handleSave, mode, pending, switchMode]);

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
        if (!controller.signal.aborted) setPreview({input: draft, error: planError(e, language)});
      }
    }, 140);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [base, draft, language]);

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
      const nextTargets = [...targets, ...points];
      change({targets: nextTargets});
      selectTargetIndex(nextTargets.length - 1);
    },
    [change, selectTargetIndex, targets],
  );

  const handlePick = (role: PlanRole, p: PlanPoint) => {
    if (busy) return;
    if (mode === 'browse') {
      const hitRadius = Math.max(10, 16 / Math.max(0.05, zoomPercent[role] / 100));
      if (role === 'pre') {
        const idx = findNearestPointIndex(targets, p, hitRadius);
        if (idx >= 0) {
          selectTargetIndex(idx);
          if (activeTab === 'register') setActiveTab('targets');
        }
      } else if (data?.board.length) {
        const idx = findNearestPointIndex(data.board, p, hitRadius);
        if (idx >= 0) {
          selectTargetIndex(idx);
          if (activeTab === 'register') setActiveTab('targets');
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
      change({targets: targets.map((v, i) => (i === selected ? p : v))});
      switchMode('browse');
    }
  };

  const handleHover = (role: PlanRole, p: PlanPoint | null) => {
    setCursorCoords(p ? {role, point: p} : null);
    if (!p || mode !== 'browse') {
      if (hoveredTarget !== -1) setHoveredTarget(-1);
      return;
    }
    const hitRadius = Math.max(10, 16 / Math.max(0.05, zoomPercent[role] / 100));
    const list = role === 'pre' ? targets : data?.board ?? [];
    const idx = list.length ? findNearestPointIndex(list, p, hitRadius) : -1;
    if (idx !== hoveredTarget) setHoveredTarget(idx);
  };

  const runAutoAlign = () => {
    const perform = () => {
      void runTask(async () => {
        if (localMarkersOnly && !plateBoundsRef.current) throw new Error('markers');
        const matched = await apiFetch<PlanPair[]>(`${base}/markers`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify(localMarkersOnly ? plateBoundsRef.current : null),
        });
        change({pairs: matched});
        switchMode('browse');
        msgApi.success(t.planning.autoAlignedNotice(matched.length));
      });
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

  const downloadExport = (kind: 'mis' | 'csv') => {
    void runTask(async () => {
      const response = await fetch(apiUrl(`${base}/project/${kind}`), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(draft),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail || `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = buildPlanExportFilename(info.names.mis, id, kind);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      msgApi.success(kind === 'csv' ? t.planning.exportedCsvNotice : t.planning.exportedMisNotice);
    });
  };

  const updateRasterAxis = (axis: 0 | 1, value: number | null) => {
    const next: [number | null, number | null] = [...rasterDraft] as [number | null, number | null];
    next[axis] = value;
    setRasterDraft(next);
    const [rx, ry] = next;
    if (rx !== null && ry !== null && Number.isInteger(rx) && Number.isInteger(ry) && rx > 0 && ry > 0) {
      change({raster: [rx, ry]});
    } else {
      change({raster: null});
    }
  };

  const anchors = pairs.map((pair) => pair[0]);
  if (pending) anchors[editPairIndex ?? pairs.length] = pending;

  const failure = error || (preview?.input === draft ? preview.error : undefined);
  const promptText =
    mode === 'anchors'
      ? pending
        ? t.planning.promptPairBoard
        : t.planning.promptPairPre
      : mode === 'move'
        ? t.planning.promptMoveTarget
        : mode === 'targets'
          ? t.planning.promptPickTargets
          : t.planning.promptBrowse;

  const totalTargetPages = Math.max(1, Math.ceil(targets.length / TARGET_PAGE_SIZE));
  const safePage = Math.min(targetPage, totalTargetPages - 1);
  const pageStart = safePage * TARGET_PAGE_SIZE;
  const pageEnd = Math.min(targets.length, pageStart + TARGET_PAGE_SIZE);
  const pagedTargets = targets.slice(pageStart, pageEnd);

  const rolesToRender: PlanRole[] =
    layout === 'pre' ? ['pre'] : layout === 'board' ? ['board'] : ['pre', 'board'];

  const rasterPartial = (rasterDraft[0] !== null) !== (rasterDraft[1] !== null);
  const canExportMis = canExportCsv && Boolean(info.method && data?.regionsValid && raster);

  const registerBadge =
    pairs.length >= 3 && affineStats.valid ? (
      <Tag color="success">{pairs.length}</Tag>
    ) : (
      <Tag color={pairs.length > 0 ? 'warning' : 'default'}>{pairs.length}</Tag>
    );

  const targetsBadge = (
    <Tag color={data?.valid.includes(false) ? 'error' : targets.length > 0 ? 'processing' : 'default'}>
      {targets.length}
    </Tag>
  );

  const exportBadge = canExportMis ? (
    <Tag color="success">
      <CheckOutlined />
    </Tag>
  ) : canExportCsv ? (
    <Tag color="processing">CSV</Tag>
  ) : null;

  return (
    <div className="planning-editor-shell">
      {msgContextHolder}
      {modalContextHolder}
      <AppHeader
        tagline={t.planning.tagline}
        projectTitle={info.names.pre}
        status={
          busy
            ? {label: t.planning.processingStatus, tone: 'processing'}
            : dirty
              ? {label: '*', tone: 'warning'}
              : undefined
        }
        onHome={handleExit}
        center={
          <div className="plan-header-tools">
            <div className="view-tabs" role="toolbar" aria-label="Editor tools">
              <button
                type="button"
                className={mode === 'browse' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => switchMode('browse')}
              >
                <MousePointer size={13} />
                <span><TranslatedText text={t.planning.modeBrowse} /></span>
              </button>
              <button
                type="button"
                className={mode === 'anchors' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => {
                  switchMode('anchors');
                  setActiveTab('register');
                }}
              >
                <Crosshair size={13} />
                <span><TranslatedText text={t.planning.modePair} /></span>
              </button>
              <button
                type="button"
                className={mode === 'targets' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => {
                  switchMode('targets');
                  setActiveTab('targets');
                }}
              >
                <Plus size={13} />
                <span><TranslatedText text={t.planning.modePickTargets} /></span>
              </button>
            </div>

            <div className="plan-layout-switch" role="group" aria-label="Viewport layout">
              {(
                [
                  {key: 'split', icon: <Columns2 size={14} />, title: t.planning.layoutSideBySide},
                  {key: 'stacked', icon: <Rows2 size={14} />, title: t.planning.layoutStacked},
                  {key: 'pre', icon: <span className="plan-layout-chip">Pre</span>, title: t.planning.layoutSinglePre},
                  {key: 'board', icon: <span className="plan-layout-chip">Plate</span>, title: t.planning.layoutSingleBoard},
                ] as const
              ).map((item) => (
                <Tooltip key={item.key} title={item.title}>
                  <button
                    type="button"
                    className={`wb-layout-btn${layout === item.key ? ' is-active' : ''}`}
                    onClick={() => setLayout(item.key)}
                  >
                    {item.icon}
                  </button>
                </Tooltip>
              ))}
            </div>
          </div>
        }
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
          <div className="plan-guidance-bar">
            <div className="plan-guidance-pill">
              <span className={`plan-guidance-dot mode-${mode}`} />
              <span>{promptText}</span>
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

          <div className={`plan-viewports layout-${layout}`}>
            {rolesToRender.map((role) => {
              const isBoard = role === 'board';
              const viewerRef = isBoard ? boardViewerRef : preViewerRef;
              return (
                <section key={role} className="plan-viewport-card">
                  <header className="plan-viewport-head">
                    <div className="plan-viewport-title">
                      <span className={`tab-dot ${isBoard ? 'dot-after' : 'dot-pre'}`} />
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
                      anchors={isBoard ? pairs.map((pair) => pair[1]) : anchors}
                      targets={isBoard ? data?.board ?? [] : targets}
                      valid={data?.valid}
                      footprint={data?.footprints?.[isBoard ? 1 : 0]}
                      regions={isBoard ? data?.polygons : undefined}
                      originals={isBoard && (originals || draft.append) ? info.outlines : undefined}
                      selected={selected}
                      hoveredTarget={hoveredTarget}
                      editingAnchorIndex={editPairIndex}
                      focus={isBoard ? focusPair.board : focusPair.pre}
                      cursorMode={mode}
                      onPick={(p) => handlePick(role, p)}
                      onHover={(p) => handleHover(role, p)}
                      onZoomChange={(z) => setZoomPercent((prev) => ({...prev, [role]: z}))}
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
              );
            })}
          </div>

          <footer className="plan-stage-footer">
            <div className="plan-legend-items">
              <span><i className="legend-swatch swatch-anchor" />{t.planning.legendLandmark}</span>
              <span><i className="legend-swatch swatch-teach" />{t.planning.legendTeach}</span>
              <span><i className="legend-swatch swatch-target" />{t.planning.legendTarget}</span>
              <span><i className="legend-swatch swatch-export" />{t.planning.legendExportArea}</span>
              <span><i className="legend-swatch swatch-original" />{t.planning.legendOriginalArea}</span>
            </div>
            <div className="plan-telemetry">
              <span>
                {t.planning.cursorLabel}:{' '}
                {cursorCoords
                  ? `${cursorCoords.role === 'pre' ? 'Pre' : 'Plate'} (${cursorCoords.point[0].toFixed(1)}, ${cursorCoords.point[1].toFixed(1)}) px`
                  : '—'}
              </span>
              <span>
                {t.planning.zoomLabel}: Pre {zoomPercent.pre}% · Plate {zoomPercent.board}%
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

        <aside className="plan-sidebar" aria-label="Planning controls">
          <div className="plan-sidebar-tabs" role="tablist">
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
                aria-selected={activeTab === tab.key}
                className={`plan-tab-btn${activeTab === tab.key ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.key)}
              >
                <span className="plan-tab-num">{tab.num}</span>
                <span className="plan-tab-label"><TranslatedText text={tab.label} /></span>
                {tab.badge}
              </button>
            ))}
          </div>

          <div className="plan-sidebar-body">
            {activeTab === 'register' && (
              <div className="plan-tab-pane">
                {pairs.length < 3 ? (
                  <Alert type="warning" showIcon message={t.planning.pairsNeedThree} />
                ) : !affineStats.valid ? (
                  <Alert type="error" showIcon message={t.planning.pairsDegenerate} />
                ) : (
                  <Alert
                    type="success"
                    showIcon
                    message={t.planning.pairsQualityOk(pairs.length, affineStats.rmsPx.toFixed(2))}
                  />
                )}

                {(editPairIndex !== undefined || pending) && (
                  <div className="plan-inline-banner">
                    <span>
                      {editPairIndex !== undefined && !pending
                        ? t.planning.rePairBanner(editPairIndex)
                        : pending
                          ? t.planning.pendingPairBanner(pending[0].toFixed(1), pending[1].toFixed(1))
                          : null}
                    </span>
                    <Button size="small" onClick={() => switchMode('anchors')}>
                      <TranslatedText text={t.planning.cancelPair} />
                    </Button>
                  </div>
                )}

                <div className="plan-section-card">
                  <div className="plan-action-row">
                    <Button
                      icon={<Sparkles size={14} />}
                      type="primary"
                      disabled={busy}
                      onClick={runAutoAlign}
                    >
                      <TranslatedText text={t.planning.autoAlign} />
                    </Button>
                    <Button
                      icon={<Crosshair size={14} />}
                      disabled={busy}
                      onClick={() => switchMode('anchors')}
                    >
                      <TranslatedText text={t.planning.modePair} />
                    </Button>
                  </div>
                  <div className="plan-check-stack">
                    <Checkbox
                      checked={localMarkersOnly}
                      disabled={busy}
                      onChange={(e) => setLocalMarkersOnly(e.target.checked)}
                    >
                      <TranslatedText text={t.planning.useCurrentPlateView} />
                    </Checkbox>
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
                </div>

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
                                  {t.planning.residualLabel(residual.toFixed(2))}
                                </span>
                              )}
                            </div>
                            <div className="plan-list-coords">
                              <span>Pre: {formatPoint(pair[0], 1)}</span>
                              <span>Plate: {formatPoint(pair[1], 1)}</span>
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
                                disabled={busy}
                                onClick={() => {
                                  switchMode('anchors');
                                  change({pairs: pairs.filter((_, j) => i !== j)});
                                }}
                              />
                            </Tooltip>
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
                {data?.valid.includes(false) && (
                  <Alert type="error" showIcon message={t.planning.targetsOutOfBounds} />
                )}

                <div className="plan-section-card">
                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.beamDiameterLabel} /></span>
                    <InputNumber<number>
                      size="small"
                      min={0.01}
                      max={100000}
                      placeholder="µm"
                      disabled={busy}
                      value={draft.diameter}
                      onChange={(diameter) => change({diameter})}
                    />
                  </div>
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
                      <strong><TranslatedText text={t.planning.targetSelectedLabel(selected)} /></strong>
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
                          disabled={busy}
                          onClick={() => {
                            const nextTargets = targets.filter((_, i) => i !== selected);
                            change({targets: nextTargets});
                            selectTargetIndex(Math.min(selected, nextTargets.length - 1));
                            switchMode('browse');
                          }}
                        />
                      </div>
                    </div>
                    <div className="plan-kv-grid">
                      <span>Pre (px)</span>
                      <code>{formatPoint(targets[selected], 2)}</code>
                      <span>{t.planning.plateCoordsLabel}</span>
                      <code>{formatPoint(data?.board[selected], 2)}</code>
                      <span>{t.planning.stageCoordsLabel}</span>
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
                        {t.planning.targetPageInfo(pageStart + 1, pageEnd, targets.length)}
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
                        const isInvalid = data?.valid[idx] === false;
                        return (
                          <div
                            key={idx}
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
                                <Tag className="plan-target-tag">#{idx + 1}</Tag>
                                <span className="plan-target-coords">{formatPoint(p, 1)} px</span>
                              </div>
                            </div>
                            <div className="plan-list-row-actions">
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<Trash2 size={13} />}
                                disabled={busy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextTargets = targets.filter((_, j) => j !== idx);
                                  change({targets: nextTargets});
                                  selectTargetIndex(
                                    selected === idx
                                      ? Math.min(idx, nextTargets.length - 1)
                                      : selected > idx
                                        ? selected - 1
                                        : selected,
                                  );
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
              <div className="plan-tab-pane">
                <div className="plan-section-card">
                  <div className="plan-kv-grid">
                    <span>{t.planning.imageFileLabel}</span>
                    <code title={info.image}>{info.image}</code>
                    <span>{t.planning.methodLabel}</span>
                    <code title={info.method ?? ''}>{info.method || t.planning.methodMissing}</code>
                  </div>

                  {mismatch && <Alert type="warning" showIcon message={t.planning.filenameMismatch} />}

                  <Checkbox
                    checked={draft.confirmed}
                    disabled={busy}
                    onChange={(e) => change({confirmed: e.target.checked})}
                  >
                    <TranslatedText text={t.planning.confirmFrameLabel} />
                  </Checkbox>

                  <Button
                    block
                    icon={<FileSpreadsheet size={15} />}
                    disabled={busy || !canExportCsv}
                    onClick={() => downloadExport('csv')}
                  >
                    <TranslatedText text={t.planning.exportCsv} />
                  </Button>
                </div>

                <div className="plan-section-card">
                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.areaPrefixLabel} /></span>
                    <Input
                      size="small"
                      maxLength={32}
                      disabled={busy}
                      value={prefixInput}
                      onBlur={() => setPrefixInput(draft.prefix)}
                      onChange={(e) => {
                        const cleaned = sanitizeAreaPrefix(e.target.value);
                        setPrefixInput(cleaned);
                        if (cleaned) change({prefix: cleaned});
                      }}
                    />
                  </div>

                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.squareSideLabel} /></span>
                    <InputNumber<number>
                      size="small"
                      min={0.01}
                      max={100000}
                      placeholder={t.planning.autoSize}
                      disabled={busy}
                      value={draft.side}
                      onChange={(side) => change({side})}
                    />
                  </div>

                  <div className="plan-field-row">
                    <span><TranslatedText text={t.planning.rasterLabel} /></span>
                    <div className="plan-raster-inputs">
                      <InputNumber<number>
                        size="small"
                        aria-label="Raster X"
                        placeholder="X"
                        precision={0}
                        min={1}
                        max={100000}
                        disabled={busy}
                        value={rasterDraft[0]}
                        onChange={(v) => updateRasterAxis(0, v)}
                      />
                      <span className="plan-raster-sep">×</span>
                      <InputNumber<number>
                        size="small"
                        aria-label="Raster Y"
                        placeholder="Y"
                        precision={0}
                        min={1}
                        max={100000}
                        disabled={busy}
                        value={rasterDraft[1]}
                        onChange={(v) => updateRasterAxis(1, v)}
                      />
                    </div>
                  </div>

                  {draft.side === null && raster && (
                    <p className="plan-export-note">{t.planning.rasterFootprint(raster[0], raster[1])}</p>
                  )}
                  {rasterPartial && (
                    <Alert type="info" showIcon message={t.planning.rasterIncomplete} />
                  )}

                  {info.areaCount > 0 && (
                    <Checkbox
                      checked={draft.append}
                      disabled={busy}
                      onChange={(e) => change({append: e.target.checked})}
                    >
                      <TranslatedText text={t.planning.appendOriginalAreas(info.areaCount)} />
                    </Checkbox>
                  )}

                  {(draft.side || raster) && targets.length > 0 && data && !data.regionsValid && (
                    <Alert type="warning" showIcon message={t.planning.regionsInvalidWarning} />
                  )}

                  <p className="plan-export-note">
                    <TranslatedText text={t.planning.exportDisclaimer} />
                  </p>

                  <Button
                    type="primary"
                    block
                    icon={<FileCode2 size={15} />}
                    disabled={busy || !canExportMis}
                    onClick={() => downloadExport('mis')}
                  >
                    <Download size={14} style={{marginRight: 4}} />
                    <TranslatedText text={t.planning.saveMisDraft} />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
