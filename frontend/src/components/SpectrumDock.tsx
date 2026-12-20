import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Button, Divider, Input, Segmented, Select, Spin, Switch, Typography} from 'antd';
import {
  LineChartOutlined,
  ReloadOutlined,
  SlidersOutlined,
  UpOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {apiFetch, errorText} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import type {IonExtractionResult} from '../ionHeatmap';
import {
  countBinsInRange,
  detectTopPeaks,
  formatMz,
  rangeToIonTarget,
} from '../spectrumUtils';
import ScrubField from './ScrubField';
import {SpectrumPlot, type SpectrumInteractionMode, type SpectrumWindowHighlight} from './SpectrumPlot';
import './SpectrumDock.css';

type MeanMeta = {id: string; region_id: string; normalization_id: string | null};
type SpectraSummary = {
  available: boolean;
  spot_count?: number;
  mz_count?: number;
  mz_min?: number;
  mz_max?: number;
  normalizations: {id: string; name: string}[];
  mean_spectra: MeanMeta[];
  regions: {id: string; name: string; spot_count: number}[];
};
type MeanSpectrumData = {
  mz: number[];
  intensities: number[];
  region_id?: string;
  normalization_id?: string | null;
};

export interface IonTargetSpec {
  mz: number;
  tolerance: number;
  unit: 'ppm' | 'Da';
}

export interface SpectrumDockProps {
  projectId: string;
  open: boolean;
  onToggleOpen: (open: boolean) => void;
  embedded?: boolean;
  onMetaChange?: (meta: {mzMin?: number; mzMax?: number; mzCount?: number}) => void;
  canOverlay: boolean;
  ionData: IonExtractionResult | null;
  activeChannelIndex: number;
  ionLoading: boolean;
  tolerance: number;
  unit: 'ppm' | 'Da';
  aggregation: 'sum' | 'max';
  onToleranceChange: (value: number) => void;
  onUnitChange: (unit: 'ppm' | 'Da') => void;
  onAggregationChange: (agg: 'sum' | 'max') => void;
  onExtractTargets: (targets: IonTargetSpec[], append: boolean) => void;
  onOpenAdvanced: () => void;
}

const MAX_WINDOW_BINS = 4096;

export function SpectrumDock({
  projectId,
  open,
  onToggleOpen,
  embedded = false,
  onMetaChange,
  canOverlay,
  ionData,
  activeChannelIndex,
  ionLoading,
  tolerance,
  unit,
  aggregation,
  onToleranceChange,
  onUnitChange,
  onAggregationChange,
  onExtractTargets,
  onOpenAdvanced,
}: SpectrumDockProps) {
  const {t, language} = useI18n();
  const languageRef = useRef(language);
  languageRef.current = language;
  const reducedMotion = useReducedMotion();
  const text = (zh: string, en: string) => (language === 'zh' ? zh : en);

  const [summary, setSummary] = useState<SpectraSummary | null>(null);
  const [meanId, setMeanId] = useState<string>();
  const [spectrum, setSpectrum] = useState<MeanSpectrumData | null>(null);
  const [loadingSpectrum, setLoadingSpectrum] = useState(false);
  const [spectrumError, setSpectrumError] = useState('');
  const [interactionMode, setInteractionMode] = useState<SpectrumInteractionMode>('peak');
  const [appendMode, setAppendMode] = useState(false);
  const [viewRange, setViewRange] = useState<{min: number; max: number} | null>(null);
  const [rangeMinInput, setRangeMinInput] = useState('');
  const [rangeMaxInput, setRangeMaxInput] = useState('');
  const [rangeWarning, setRangeWarning] = useState('');
  const meanAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setSummary(null);
    setMeanId(undefined);
    setSpectrum(null);
    setSpectrumError('');
    setViewRange(null);
    setRangeWarning('');
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    apiFetch<SpectraSummary>(`/projects/${encodeURIComponent(projectId)}/spectra`)
      .then((res) => {
        if (!active) return;
        setSummary(res);
        onMetaChange?.({mzMin: res.mz_min, mzMax: res.mz_max, mzCount: res.mz_count});
        if (res.available && res.mean_spectra.length) {
          setMeanId((prev) => {
            if (prev && res.mean_spectra.some((m) => m.id === prev)) return prev;
            const preferred = res.mean_spectra.find((m) => !m.normalization_id) ?? res.mean_spectra[0];
            return preferred?.id;
          });
        }
      })
      .catch((err) => {
        if (active) setSpectrumError(errorText(err, languageRef.current));
      });
    return () => {
      active = false;
    };
  }, [open, projectId, onMetaChange]);

  useEffect(() => {
    if (!open || !meanId) return;
    meanAbortRef.current?.abort();
    const controller = new AbortController();
    meanAbortRef.current = controller;
    setLoadingSpectrum(true);
    setSpectrumError('');
    apiFetch<MeanSpectrumData>(
      `/projects/${encodeURIComponent(projectId)}/spectra/mean?id=${encodeURIComponent(meanId)}`,
      {signal: controller.signal},
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setSpectrum(data);
        setLoadingSpectrum(false);
        if (data.mz.length) {
          const min = data.mz[0];
          const max = data.mz[data.mz.length - 1];
          setViewRange({min, max});
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setSpectrumError(errorText(err, languageRef.current));
        setLoadingSpectrum(false);
      });
    return () => controller.abort();
  }, [open, meanId, projectId]);

  // Trigger OpenSeadragon resize when dock expands or collapses.
  useEffect(() => {
    const delay = reducedMotion ? 20 : 260;
    const id = window.setTimeout(() => window.dispatchEvent(new Event('resize')), delay);
    return () => window.clearTimeout(id);
  }, [open, reducedMotion]);

  const topPeaks = useMemo(() => {
    if (!spectrum?.mz.length) return [];
    return detectTopPeaks(spectrum.mz, spectrum.intensities, 12, 1.0);
  }, [spectrum]);

  const activeWindows: SpectrumWindowHighlight[] = useMemo(
    () =>
      (ionData?.channels ?? []).map((ch, idx) => ({
        mzMin: ch.mz_min,
        mzMax: ch.mz_max,
        label: `${ch.mz}`,
        active: idx === activeChannelIndex,
      })),
    [ionData, activeChannelIndex],
  );

  const activeChannel = ionData?.channels[activeChannelIndex] ?? ionData?.channels[0];

  const handleSelectPeak = useCallback(
    (mzVal: number) => {
      if (!canOverlay) return;
      setRangeWarning('');
      const rounded = Number(mzVal.toFixed(6));
      onExtractTargets([{mz: rounded, tolerance, unit}], appendMode);
    },
    [canOverlay, tolerance, unit, appendMode, onExtractTargets],
  );

  const handleSelectRange = useCallback(
    (mzMin: number, mzMax: number, binsFromPlot?: number) => {
      if (!canOverlay) return;
      const bins = binsFromPlot ?? (spectrum ? countBinsInRange(spectrum.mz, mzMin, mzMax) : 0);
      if (bins > MAX_WINDOW_BINS) {
        setRangeWarning(t.workbench.spectrumOverBinLimit(bins, MAX_WINDOW_BINS));
        return;
      }
      setRangeWarning('');
      setRangeMinInput(mzMin.toFixed(4));
      setRangeMaxInput(mzMax.toFixed(4));
      const target = rangeToIonTarget(mzMin, mzMax, spectrum?.mz);
      onExtractTargets([{mz: target.mz, tolerance: target.tolerance, unit: 'Da'}], appendMode);
    },
    [canOverlay, spectrum, t.workbench, appendMode, onExtractTargets],
  );

  const applyManualRange = () => {
    const min = Number(rangeMinInput.trim());
    const max = Number(rangeMaxInput.trim());
    if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= 0 || max <= min) {
      setRangeWarning(text('请输入有效的起止 m/z 区间（上限需大于下限）。', 'Enter valid positive min and max m/z values.'));
      return;
    }
    handleSelectRange(min, max);
  };

  const zoomSpectrum = (factor: number) => {
    if (!spectrum?.mz.length || !viewRange) return;
    const fullMin = spectrum.mz[0];
    const fullMax = spectrum.mz[spectrum.mz.length - 1];
    const center = (viewRange.min + viewRange.max) / 2;
    const span = Math.min(fullMax - fullMin, Math.max(0.1, (viewRange.max - viewRange.min) * factor));
    const min = Math.max(fullMin, center - span / 2);
    const max = Math.min(fullMax, min + span);
    setViewRange({min, max});
  };

  const resetSpectrumZoom = () => {
    if (!spectrum?.mz.length) return;
    setViewRange({min: spectrum.mz[0], max: spectrum.mz[spectrum.mz.length - 1]});
  };

  const meanOptions = useMemo(
    () =>
      (summary?.mean_spectra ?? []).map((item) => {
        const reg = summary?.regions.find((r) => r.id === item.region_id)?.name || item.region_id || text('全部区域', 'All regions');
        const norm = summary?.normalizations.find((n) => n.id === item.normalization_id)?.name || item.normalization_id || text('原始强度', 'Raw');
        return {value: item.id, label: `${reg} · ${norm}`};
      }),
    [summary, language],
  );

  const dockBody = (
    <div className="spectrum-dock-body">
          <div className="spectrum-dock-toolbar">
            <div className="spectrum-dock-group">
              {meanOptions.length > 0 && (
                <Select
                  size="small"
                  style={{minWidth: 190}}
                  value={meanId}
                  onChange={setMeanId}
                  options={meanOptions}
                  aria-label={text('选择平均光谱', 'Select mean spectrum')}
                />
              )}

              <Segmented
                size="small"
                value={interactionMode}
                onChange={(val) => setInteractionMode(val as SpectrumInteractionMode)}
                options={[
                  {value: 'peak', label: <TranslatedText text={t.workbench.spectrumModePeak} />},
                  {value: 'range', label: <TranslatedText text={t.workbench.spectrumModeRange} />},
                ]}
              />

              <div className="spectrum-dock-zoom-btns">
                <Button size="small" icon={<ZoomInOutlined />} onClick={() => zoomSpectrum(0.5)} title={text('放大 m/z', 'Zoom in m/z')} />
                <Button size="small" icon={<ZoomOutOutlined />} onClick={() => zoomSpectrum(2)} title={text('缩小 m/z', 'Zoom out m/z')} />
                <Button size="small" icon={<ReloadOutlined />} onClick={resetSpectrumZoom}>
                  <TranslatedText text={t.workbench.spectrumResetZoom} />
                </Button>
              </div>
            </div>

            <div className="spectrum-dock-group">
              <ScrubField
                className="sb-scrub-chip"
                label={text('容差', 'Tol')}
                suffix={unit}
                size="sm"
                value={tolerance}
                min={0}
                max={unit === 'ppm' ? 500 : 10}
                step={unit === 'ppm' ? 1 : 0.005}
                accent="#2d6a5b"
                chipColor="#ffffff"
                onChange={onToleranceChange}
                onCommit={onToleranceChange}
              />
              <Select
                size="small"
                style={{width: 68}}
                value={unit}
                onChange={onUnitChange}
                options={[{value: 'ppm', label: 'ppm'}, {value: 'Da', label: 'Da'}]}
                aria-label={text('容差单位', 'Tolerance unit')}
              />
              <Select
                size="small"
                style={{width: 82}}
                value={aggregation}
                onChange={onAggregationChange}
                options={[
                  {value: 'sum', label: text('求和', 'Sum')},
                  {value: 'max', label: text('最大', 'Max')},
                ]}
                aria-label={text('窗口内聚合', 'Window aggregation')}
              />
              <Divider type="vertical" style={{marginInline: 2, height: 16}} />
              <label className="spectrum-dock-append">
                <span><TranslatedText text={t.workbench.spectrumAppendChannel} /></span>
                <Switch size="small" checked={appendMode} onChange={setAppendMode} />
              </label>
            </div>
          </div>

          <div className="spectrum-dock-toolbar">
            <div className="spectrum-dock-peaks" style={{flex: '1 1 360px'}}>
              <span className="spectrum-dock-peaks-label"><TranslatedText text={t.workbench.spectrumTopPeaks} />:</span>
              {topPeaks.map((pk) => {
                const isActive = Boolean(activeChannel && Math.abs(activeChannel.mz - pk.mz) <= Math.max(0.01, activeChannel.mz_max - activeChannel.mz_min));
                return (
                  <button
                    key={pk.index}
                    type="button"
                    className={`spectrum-peak-chip${isActive ? ' is-active' : ''}`}
                    onClick={() => handleSelectPeak(pk.mz)}
                    disabled={!canOverlay}
                  >
                    {formatMz(pk.mz, 4)}
                  </button>
                );
              })}
              {!topPeaks.length && !loadingSpectrum && (
                <Typography.Text type="secondary" style={{fontSize: 11}}>
                  <TranslatedText text={summary?.mean_spectra.length ? text('未检测到显著峰', 'No prominent peaks detected') : text('此 SBD 无预存平均光谱，可在上方或单点详情中查询', 'No precomputed mean spectrum; query spot or enter m/z')} />
                </Typography.Text>
              )}
            </div>

            <div className="spectrum-dock-range-bar">
              <Input
                size="small"
                className="spectrum-dock-range-input"
                placeholder={text('起始 m/z', 'Min m/z')}
                value={rangeMinInput}
                onChange={(e) => setRangeMinInput(e.target.value)}
                onPressEnter={applyManualRange}
                aria-label={text('起始 m/z', 'Min m/z')}
              />
              <span className="spectrum-dock-sep">–</span>
              <Input
                size="small"
                className="spectrum-dock-range-input"
                placeholder={text('结束 m/z', 'Max m/z')}
                value={rangeMaxInput}
                onChange={(e) => setRangeMaxInput(e.target.value)}
                onPressEnter={applyManualRange}
                aria-label={text('结束 m/z', 'Max m/z')}
              />
              <Button size="small" disabled={!canOverlay} onClick={applyManualRange}>
                <TranslatedText text={t.workbench.spectrumRangeApply} />
              </Button>
            </div>
          </div>

          {spectrumError && <Alert type="error" showIcon message={spectrumError} />}
          {rangeWarning && <Alert type="warning" showIcon message={rangeWarning} />}

          {loadingSpectrum && !spectrum ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
              <Spin size="small" />
              <span><TranslatedText text={text('正在载入平均光谱波形…', 'Loading mean spectrum…')} /></span>
            </div>
          ) : (
            <SpectrumPlot
              mz={spectrum?.mz ?? []}
              intensities={spectrum?.intensities ?? []}
              mode="profile"
              height={embedded ? 190 : 176}
              interactionMode={interactionMode}
              activeWindows={activeWindows}
              maxWindowBins={MAX_WINDOW_BINS}
              viewRange={viewRange}
              onViewRangeChange={setViewRange}
              onSelectPeak={handleSelectPeak}
              onSelectRange={handleSelectRange}
            />
          )}
    </div>
  );

  if (embedded) {
    return open ? <div className="spectrum-dock spectrum-dock--embedded is-open">{dockBody}</div> : null;
  }

  return (
    <div className={`spectrum-dock${open ? ' is-open' : ''}`}>
      <div className="spectrum-dock-bar">
        <div className="spectrum-dock-bar-left">
          <button
            type="button"
            className="spectrum-dock-title"
            style={{background: 'transparent', border: 0, cursor: 'pointer', padding: 0}}
            onClick={() => onToggleOpen(!open)}
          >
            <LineChartOutlined />
            <span><TranslatedText text={t.workbench.spectrumDockTitle} /></span>
          </button>
          {summary?.mz_min != null && summary?.mz_max != null && (
            <span className="spectrum-dock-meta">
              {summary.mz_min.toFixed(0)}–{summary.mz_max.toFixed(0)} m/z · {summary.mz_count?.toLocaleString()} bins
            </span>
          )}
          {activeChannel && (
            <span className="spectrum-dock-active">
              <TranslatedText text={text('当前热图', 'Active')} />: {formatMz(activeChannel.mz, 4)} ± {activeChannel.tolerance} {activeChannel.unit}
            </span>
          )}
          {ionLoading && (
            <span className="spectrum-dock-meta">
              <Spin size="small" />
              {text('正在更新热图…', 'Updating heatmap…')}
            </span>
          )}
        </div>

        <div className="spectrum-dock-bar-right">
          <Button size="small" type="text" icon={<SlidersOutlined />} onClick={onOpenAdvanced}>
            {text('高级 / CSV 导出', 'Advanced / CSV')}
          </Button>
          <Button
            size="small"
            icon={<UpOutlined className={`spectrum-dock-chevron${open ? ' is-open' : ''}`} />}
            onClick={() => onToggleOpen(!open)}
          >
            {open ? t.workbench.spectrumDockClose : t.workbench.spectrumDockOpen}
          </Button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="spectrum-dock-body"
            initial={reducedMotion ? {opacity: 0} : {height: 0, opacity: 0}}
            animate={reducedMotion ? {opacity: 1} : {height: 'auto', opacity: 1}}
            exit={reducedMotion ? {opacity: 0} : {height: 0, opacity: 0}}
            transition={{
              height: {duration: reducedMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1]},
              opacity: {duration: reducedMotion ? 0 : 0.18, ease: 'easeOut'},
            }}
            onAnimationComplete={() => window.dispatchEvent(new Event('resize'))}
            style={{overflow: 'hidden'}}
          >
            {dockBody}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
