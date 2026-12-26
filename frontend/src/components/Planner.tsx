import {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Button, Card, Empty, Input, Popconfirm, Progress, Spin, Typography} from 'antd';
import {
  CloseOutlined,
  FileTextOutlined,
  PictureOutlined,
  SearchOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {Compass} from 'lucide-react';
import {apiFetch, apiUrl} from '../api';
import {sha256Hex} from '../hash';
import {TranslatedText, useI18n} from '../i18n';
import {
  PLAN_CHUNK_BYTES,
  formatPlanBytes,
  isBoardFilenameMismatch,
  planError,
  validatePlanFile,
  type PlanInputRole,
} from '../planning';
import type {PlanInfo, TargetPlan} from '../types';
import {AppHeader} from './AppHeader';
import CardSwap from './CardSwap';
import GradientASCII from './GradientASCII';
import {InfoHint} from './InfoHint';
import LetterGlitch from './LetterGlitch';
import ShredOverlay, {
  prefersReducedMotion,
  preloadShredImages,
  prepareShred,
  resolveShredTexture,
  type ShredOverlayHandle,
} from './ShredOverlay';
import './ProjectHome.css';
import './planning.css';

const PlanningEditor = lazy(() => import('./PlanningEditor'));

type Session = {id: string; info: PlanInfo; plan?: TargetPlan | null};
type HistoryItem = {
  id: string; name: string; count: number; pairs: number; modified: number;
  strategy: TargetPlan['strategy'] | null; gridStep: number | null;
  template: string | null; raster: [number, number] | null;
};


function TemplateReference({file, board}: {file: File; board?: File}) {
  const {t, language} = useI18n();
  const [preview, setPreview] = useState<{file: File; image: string} | null>(null);

  useEffect(() => {
    let active = true;
    // Preview only. The server validates calibration and plate bounds on import.
    void file.text().then((xml) => {
      if (!active || /<!DOCTYPE/i.test(xml)) return '';
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      return doc.querySelector('ImagingSequence > ImageFile')?.textContent?.trim() ?? '';
    }).catch(() => '').then((image) => {
      if (active) setPreview({file, image});
    });
    return () => {active = false;};
  }, [file]);

  if (preview?.file !== file) return <Spin size="small" />;
  const {image} = preview;
  if (!image) return <Alert type="warning" showIcon message={planError(new Error('template'), language)} />;
  const mismatch = board && isBoardFilenameMismatch(image, board.name);
  return (
    <div aria-live="polite" className="plan-board-reference">
      <div><TranslatedText text={t.planning.imageFileLabel} />：<strong>{image.split(/[\\/]/).pop()}</strong></div>
      {board && <div><TranslatedText text={t.planning.boardTitle} />：<strong>{board.name}</strong></div>}
      {mismatch && <Alert type="warning" showIcon message={<TranslatedText text={t.planning.filenameMismatch} />} />}
    </div>
  );
}

interface PlannerProps {
  planId?: string;
  onSelectPlan: (id?: string) => void;
  onHome: () => void;
}

export default function Planner({planId, onSelectPlan, onHome}: PlannerProps) {
  const {t, language} = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [openingPlan, setOpeningPlan] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [failedThumbnails, setFailedThumbnails] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const historySectionRef = useRef<HTMLElement>(null);
  const shredderRef = useRef<ShredOverlayHandle>(null);
  const historyItemRefs = useRef(new Map<string, HTMLElement>());
  const roles: PlanInputRole[] = ['mis', 'board', 'pre'];
  const [files, setFiles] = useState<Partial<Record<PlanInputRole, File>>>({});
  const [dragRole, setDragRole] = useState<PlanInputRole | null>(null);
  const [uploadState, setUploadState] = useState<{
    percent: number;
    sentBytes: number;
    totalBytes: number;
    filename: string;
    preparing: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  const inputRefs = useRef<Partial<Record<PlanInputRole, HTMLInputElement | null>>>({});
  const abortRef = useRef<AbortController | null>(null);
  const onSelectPlanRef = useRef(onSelectPlan);
  onSelectPlanRef.current = onSelectPlan;
  const languageRef = useRef(language);
  languageRef.current = language;

  useEffect(() => {
    if (!planId) {
      setSession(null);
      setOpeningPlan(false);
      return;
    }
    if (session?.id === planId) return;
    let active = true;
    setOpeningPlan(true);
    setError('');
    apiFetch<Omit<Session, 'id'>>(`/plans/${encodeURIComponent(planId)}`)
      .then((data) => {
        if (!active) return;
        setSession({id: planId, ...data});
        setFiles({});
      })
      .catch((e) => {
        if (!active) return;
        setError(planError(e, languageRef.current));
        setSession(null);
        onSelectPlanRef.current(undefined);
      })
      .finally(() => {
        if (active) setOpeningPlan(false);
      });
    return () => {
      active = false;
    };
  }, [planId, session?.id]);

  useEffect(() => {
    if (planId || session) return;
    let active = true;
    setHistoryLoading(true);
    apiFetch<HistoryItem[]>('/plans')
      .then((items) => {
        if (active) setHistory(items);
      })
      .catch((e) => {
        if (active) setError(planError(e, languageRef.current));
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [planId, session]);

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter((item) => item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q));
  }, [history, historyQuery]);

  useEffect(() => {
    if (!filteredHistory.length) return;
    const timer = window.setTimeout(() => preloadShredImages(historySectionRef.current), 250);
    return () => window.clearTimeout(timer);
  }, [filteredHistory.length, selectedHistoryId]);

  const setHistoryItemRef = (id: string) => (node: HTMLElement | null) => {
    if (node) historyItemRefs.current.set(id, node);
    else historyItemRefs.current.delete(id);
  };

  const handleDeletePlan = async (item: HistoryItem) => {
    if (deleting || uploadState !== null) return;
    setDeleting(true);
    setError('');
    try {
      const rawEl = historyItemRefs.current.get(item.id);
      const targetEl = rawEl ? ((rawEl.closest('.card-swap-slot') as HTMLElement | null) ?? rawEl) : null;
      const prepared = targetEl && !prefersReducedMotion() ? prepareShred(targetEl) : null;
      const texture = prepared ? await resolveShredTexture(prepared) : null;
      await apiFetch(`/plans/${encodeURIComponent(item.id)}`, {method: 'DELETE'});
      if (prepared && texture) {
        shredderRef.current?.launch(prepared, texture);
      }
      const index = filteredHistory.findIndex((entry) => entry.id === item.id);
      const next = filteredHistory[index + 1] ?? filteredHistory[index - 1] ?? null;
      setHistory((prev) => prev.filter((entry) => entry.id !== item.id));
      if (selectedHistoryId === item.id) {
        setSelectedHistoryId(next ? next.id : null);
      }
    } catch (err) {
      setError(planError(err, language));
    } finally {
      setDeleting(false);
    }
  };

  const handleFilePick = (role: PlanInputRole, file: File | undefined) => {
    if (!file || uploadState !== null) return;
    const errCode = validatePlanFile(role, file);
    if (errCode) {
      setError(planError(new Error(errCode), language));
      return;
    }
    setError('');
    setFiles((prev) => ({...prev, [role]: file}));
  };

  const clearFile = (role: PlanInputRole) => {
    if (uploadState !== null) return;
    setFiles((prev) => {
      const next = {...prev};
      delete next[role];
      return next;
    });
  };

  const openPlan = (id: string) => {
    if (uploadState !== null) return;
    setError('');
    onSelectPlan(id);
  };

  const cancelUpload = () => {
    abortRef.current?.abort();
  };

  const startUpload = async () => {
    const {pre, board, mis} = files;
    if (!pre || !board || uploadState !== null) return;
    const uploadRoles = roles.filter((role) => Boolean(files[role]));
    const totalBytes = uploadRoles.reduce((sum, role) => sum + files[role]!.size, 0);
    const controller = new AbortController();
    abortRef.current = controller;
    setError('');
    setUploadState({percent: 0, sentBytes: 0, totalBytes, filename: pre.name, preparing: false});
    let createdId = '';

    try {
      for (const role of uploadRoles) {
        const errCode = validatePlanFile(role, files[role]!);
        if (errCode) throw new Error(errCode);
      }
      const response = await apiFetch<{id: string}>('/plans', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({pre: pre.name, board: board.name, mis: mis?.name ?? null}),
        signal: controller.signal,
      });
      createdId = response.id;
      let sentBytes = 0;

      for (const role of uploadRoles) {
        const file = files[role]!;
        for (let offset = 0; offset < file.size;) {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const chunk = await file.slice(offset, offset + PLAN_CHUNK_BYTES).arrayBuffer();
          const hash = await sha256Hex(chunk);
          await apiFetch(`/plans/${encodeURIComponent(createdId)}/inputs/${role}?offset=${offset}`, {
            method: 'PUT',
            headers: {'X-Chunk-SHA256': hash},
            body: chunk,
            signal: controller.signal,
          });
          offset += chunk.byteLength;
          sentBytes += chunk.byteLength;
          setUploadState({
            percent: Math.min(99, Math.floor((100 * sentBytes) / Math.max(1, totalBytes))),
            sentBytes,
            totalBytes,
            filename: file.name,
            preparing: false,
          });
        }
      }

      setUploadState({
        percent: 100,
        sentBytes: totalBytes,
        totalBytes,
        filename: pre.name,
        preparing: true,
      });
      await apiFetch<PlanInfo>(`/plans/${encodeURIComponent(createdId)}/prepare`, {
        method: 'POST',
        signal: controller.signal,
      });
      setFiles({});
      onSelectPlan(createdId);
    } catch (e) {
      if (createdId) {
        await apiFetch(`/plans/${encodeURIComponent(createdId)}/inputs`, {method: 'DELETE'}).catch(() => undefined);
      }
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        setError(planError(e, language));
      }
    } finally {
      abortRef.current = null;
      setUploadState(null);
    }
  };

  if (openingPlan) {
    return (
      <div className="route-loading" role="status" aria-busy="true">
        <GradientASCII />
        <div className="route-loading-inner">
          <Spin />
          <span><TranslatedText text={t.planning.loadingPlan} /></span>
        </div>
      </div>
    );
  }

  if (session) {
    return (
      <Suspense fallback={
        <div className="route-loading" role="status" aria-busy="true">
          <GradientASCII />
          <div className="route-loading-inner">
            <Spin />
            <span><TranslatedText text={t.planning.loadingPlan} /></span>
          </div>
        </div>
      }>
        <PlanningEditor
          onTemplate={(info) => setSession((prev) => prev ? {...prev, info} : prev)}
          key={session.id}
          id={session.id}
          info={session.info}
          plan={session.plan}
          onSaved={(nextPlan) => setSession((prev) => (prev ? {...prev, plan: nextPlan} : prev))}
          onExit={() => {
            onSelectPlan(undefined);
          }}
        />
      </Suspense>
    );
  }

  const roleMeta: Record<PlanInputRole, {title: string; hint: string; accept: string; isTemplate?: boolean}> = {
    pre: {
      title: t.planning.rolePre,
      hint: t.planning.rolePreHint,
      accept: '.png,.tif,.tiff',
    },
    board: {
      title: t.planning.roleBoard,
      hint: t.planning.roleBoardHint,
      accept: '.png,.tif,.tiff',
    },
    mis: {
      title: t.planning.roleMis,
      hint: t.planning.roleMisHint,
      accept: '.mis',
      isTemplate: true,
    },
  };

  const readyToImport = Boolean(files.pre?.size && files.board?.size) && uploadState === null;

  return (
    <div className="planning-page">
      <LetterGlitch />
      <AppHeader onHome={uploadState ? undefined : onHome} tagline={t.planning.tagline} />
      <main className="plan-home">
        <section className="home-intro">
          <Typography.Title><TranslatedText text={t.planning.heroTitle} /></Typography.Title>
          <Typography.Paragraph><TranslatedText text={t.planning.heroDesc} /></Typography.Paragraph>
        </section>

        <div className="home-grid">
          <Card className="home-import-card plan-import-card" variant="borderless">
            <div className="home-card-heading">
              <Typography.Title level={3}><TranslatedText text={t.planning.importCardTitle} /></Typography.Title>
              <InfoHint content={t.planning.importCardDesc} label={t.planning.importCardDesc} placement="right" />
            </div>

            <div className="plan-dropzones">
              {roles.map((role) => {
                const meta = roleMeta[role];
                const file = files[role];
                const isDrag = dragRole === role;
                return (
                  <div
                    key={role}
                    className={`plan-dropzone${file ? ' is-filled' : ''}${isDrag ? ' is-dragging' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (uploadState === null) setDragRole(role);
                    }}
                    onDragLeave={() => setDragRole((curr) => (curr === role ? null : curr))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragRole(null);
                      handleFilePick(role, e.dataTransfer.files?.[0]);
                    }}
                  >
                    <input
                      ref={(el) => {
                        inputRefs.current[role] = el;
                      }}
                      type="file"
                      hidden
                      disabled={uploadState !== null}
                      accept={meta.accept}
                      onChange={(e) => {
                        handleFilePick(role, e.target.files?.[0]);
                        e.currentTarget.value = '';
                      }}
                    />
                    <div className="plan-dropzone-head">
                      <span className="plan-dropzone-title">
                        {meta.isTemplate ? <FileTextOutlined /> : <PictureOutlined />}
                        <span><TranslatedText text={meta.title} /></span>
                      </span>
                      <Button
                        size="small"
                        icon={<UploadOutlined />}
                        disabled={uploadState !== null}
                        onClick={() => inputRefs.current[role]?.click()}
                      >
                        <TranslatedText text={t.common.selectFile} />
                      </Button>
                    </div>
                    {file ? (
                      <div className="plan-dropzone-file">
                        <span className="plan-dropzone-filename" title={file.name}>{file.name}</span>
                        <span className="plan-dropzone-meta">{formatPlanBytes(file.size)}</span>
                        <Button
                          type="text"
                          size="small"
                          icon={<CloseOutlined />}
                          disabled={uploadState !== null}
                          aria-label={t.common.remove}
                          onClick={() => clearFile(role)}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="plan-dropzone-empty"
                        disabled={uploadState !== null}
                        onClick={() => inputRefs.current[role]?.click()}
                      >
                        <span><TranslatedText text={meta.hint} /></span>
                        <small><TranslatedText text={t.planning.dropOrClick} /></small>
                      </button>
                    )}
                    {role === 'mis' && file && <TemplateReference file={file} board={files.board} />}
                  </div>
                );
              })}
            </div>

            {uploadState && (
              <div className="upload-progress-block" role="status">
                <div className="upload-progress-heading">
                  <span>
                    <TranslatedText
                      text={
                        uploadState.preparing
                          ? t.planning.btnBuildingTiles
                          : t.planning.uploadingFile(uploadState.filename)
                      }
                    />
                  </span>
                  <span className="upload-progress-percent">{uploadState.percent}%</span>
                </div>
                <Progress
                  percent={uploadState.percent}
                  showInfo={false}
                  status={uploadState.preparing ? 'active' : 'normal'}
                  strokeColor="#2d6a5b"
                />
                <Typography.Text type="secondary">
                  {formatPlanBytes(uploadState.sentBytes)} / {formatPlanBytes(uploadState.totalBytes)}
                </Typography.Text>
              </div>
            )}

            <div className="home-actions plan-import-actions">
              <Button
                type="primary"
                loading={uploadState !== null}
                disabled={!readyToImport}
                onClick={startUpload}
              >
                <TranslatedText
                  text={uploadState?.preparing ? t.planning.btnBuildingTiles : t.planning.btnImportAndPlan}
                />
              </Button>
              {uploadState && !uploadState.preparing && (
                <Button danger onClick={cancelUpload}>
                  <TranslatedText text={t.common.cancel} />
                </Button>
              )}
            </div>

            {error && (
              <Alert
                type="error"
                showIcon
                closable
                onClose={() => setError('')}
                message={<TranslatedText text={t.common.operationFailed} />}
                description={error}
              />
            )}
          </Card>

          <section ref={historySectionRef} className="home-lens-card plan-history-card" aria-label={t.planning.historyCardTitle}>
            <div className="home-lens-heading history-project-heading">
              <div>
                <h3><TranslatedText text={t.planning.historyCardTitle} /></h3>
              </div>
              <span className="home-lens-count">
                <TranslatedText text={t.planning.historyCount(history.length)} />
              </span>
            </div>

            {history.length > 4 && (
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={t.planning.historySearchPlaceholder}
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                className="plan-history-search"
              />
            )}

            {historyLoading && history.length === 0 ? (
              <div className="plan-history-empty-filter">
                <Spin />
              </div>
            ) : history.length === 0 ? (
              <div className="home-empty" role="status">
                <div className="home-empty-icon" aria-hidden="true">
                  <Compass size={20} />
                </div>
                <strong><TranslatedText text={t.planning.historyEmptyTitle} /></strong>
                <p><TranslatedText text={t.planning.historyEmptyDesc} /></p>
              </div>
            ) : filteredHistory.length === 0 ? (
              <div className="plan-history-empty-filter">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<TranslatedText text={t.planning.historySearchPlaceholder} />} />
              </div>
            ) : (() => {
              const activeHistory = filteredHistory.find((item) => item.id === selectedHistoryId) ?? filteredHistory[0];
              return (
                <CardSwap
                  activeId={activeHistory.id}
                  onChange={setSelectedHistoryId}
                  items={filteredHistory.map((item) => ({
                    id: item.id,
                    label: item.name,
                    content: (
                      <article ref={setHistoryItemRef(item.id)} className="history-project-card" aria-label={item.name}>
                        <Popconfirm
                          title={t.history.deleteConfirmTitle}
                          okText={t.history.deleteConfirmOk}
                          cancelText={t.common.cancel}
                          okButtonProps={{danger: true}}
                          placement="topRight"
                          onConfirm={() => handleDeletePlan(item)}
                        >
                          <button
                            type="button"
                            className="history-project-delete history-project-delete--card"
                            disabled={deleting || uploadState !== null}
                            aria-label={`${t.history.deleteRecord}: ${item.name}`}
                            title={t.history.deleteRecord}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <CloseOutlined />
                          </button>
                        </Popconfirm>
                        {failedThumbnails.has(item.id) ? (
                          <div className="history-project-image history-project-image-placeholder">
                            <span><PictureOutlined /> <TranslatedText text={t.history.noPreview} /></span>
                          </div>
                        ) : (
                          <img
                            className="history-project-image"
                            src={apiUrl(`/plans/${encodeURIComponent(item.id)}/thumbnail`)}
                            alt={item.name}
                            draggable={false}
                            onError={() => setFailedThumbnails((prev) => new Set(prev).add(item.id))}
                          />
                        )}
                        <div className="history-project-card-title">
                          <strong title={item.name}>{item.name}</strong>
                          {!item.template && (
                            <span className="history-project-status">
                              <TranslatedText text={t.planning.pendingTemplate} />
                            </span>
                          )}
                        </div>
                        <div className="lens-project-specs">
                          <span><TranslatedText text={t.planning.enabledCount} /> {item.count}</span>
                          <span><TranslatedText text={t.planning.landmarks} /> {item.pairs}</span>
                          {item.gridStep && item.strategy ? <span>{t.planning[item.strategy]} · {item.gridStep} µm</span>
                            : item.raster && <span>{item.raster.join(' × ')} µm</span>}
                          <span>{new Date(item.modified * 1000).toLocaleString(language)}</span>
                          {item.template && <span title={item.template}>{item.template}</span>}
                        </div>
                        <div className="history-project-card-actions">
                          <Button
                            type="primary"
                            size="small"
                            disabled={deleting || uploadState !== null}
                            onClick={() => openPlan(item.id)}
                          >
                            <TranslatedText text={t.planning.openPlan} />
                          </Button>
                        </div>
                      </article>
                    ),
                  }))}
                />
              );
            })()}
          </section>
        </div>
      </main>
      <ShredOverlay ref={shredderRef} />
    </div>
  );
}
