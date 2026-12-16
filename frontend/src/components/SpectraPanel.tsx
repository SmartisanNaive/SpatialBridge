import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Button, Input, Segmented, Select, Space, Table, Typography} from 'antd';
import {
  CloseOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  HeatMapOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {apiFetch, errorText} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import type {IonExtractionResult} from '../ionHeatmap';
import {countBinsInRange, detectTopPeaks, formatMz, rangeToIonTarget} from '../spectrumUtils';
import ScrubField from './ScrubField';
import {SpectrumPlot, type SpectrumInteractionMode} from './SpectrumPlot';
import './SpectraPanel.css';

type Summary = {
  available: boolean;
  reason?: string;
  filename?: string;
  spot_count?: number;
  mz_count?: number;
  mz_min?: number;
  mz_max?: number;
  producer?: string;
  version?: number | null;
  normalizations: {id: string; name: string}[];
  mean_spectra: {id: string; region_id: string; normalization_id: string | null}[];
  regions: {id: string; name: string; spot_count: number}[];
  spot_spectra_available: boolean;
};
type Spectrum = {mz: number[]; intensities: number[]; spot_id?: number; region_id?: string; normalization_id?: string | null};
type Ions = IonExtractionResult;
type TargetItem = {mz: number; tolerance: number; unit: 'ppm' | 'Da'; label: string};

const MAX_WINDOW_BINS = 4096;

function useQuery<T>(key: string) {
  const currentKey = useRef(key);
  currentKey.current = key;
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState<{key: string; data?: T; error?: unknown; loading: boolean}>({key, loading: false});
  useEffect(() => {
    controller.current?.abort();
    return () => { controller.current?.abort(); };
  }, [key]);
  const run = useCallback(async (path: string, init?: RequestInit) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setState({key, loading: true});
    try {
      const data = await apiFetch<T>(path, {...init, signal: request.signal});
      if (request.signal.aborted || currentKey.current !== key || controller.current !== request) return;
      setState({key, data, loading: false});
      return data;
    } catch (error) {
      if (!request.signal.aborted && currentKey.current === key && controller.current === request) setState({key, error, loading: false});
    }
  }, [key]);
  return {...(state.key === key ? state : {key, data: undefined, error: undefined, loading: false}), run};
}

function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const escape = (value: string | number | null | undefined) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const blob = new Blob(['\ufeff', rows.map((row) => row.map(escape).join(',')).join('\r\n')], {type: 'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SpectraPanel({
  projectId,
  initialIons = null,
  activeChannelIndex = 0,
  canOverlay = false,
  onApplyIonHeatmap,
  onSourceReady,
}: {
  projectId: string;
  initialIons?: IonExtractionResult | null;
  activeChannelIndex?: number;
  canOverlay?: boolean;
  onApplyIonHeatmap?: (data: IonExtractionResult, channelIndex: number) => void;
  onSourceReady?: (available: boolean) => void;
}) {
  const {language} = useI18n();
  const text = (zh: string, en: string) => (language === 'zh' ? zh : en);
  const base = `/projects/${encodeURIComponent(projectId)}/spectra`;

  const [sourceVersion, setSourceVersion] = useState(0);
  const [path, setPath] = useState('');
  const [editingSource, setEditingSource] = useState(false);
  const [meanId, setMeanId] = useState<string>();

  const [targets, setTargets] = useState<TargetItem[]>(() =>
    initialIons?.channels.length
      ? initialIons.channels.map((c) => ({mz: c.mz, tolerance: c.tolerance, unit: c.unit, label: `${c.mz} ± ${c.tolerance} ${c.unit}`}))
      : [{mz: 726.5025, tolerance: 5, unit: 'ppm', label: '726.5025 ± 5 ppm'}],
  );
  const [manualMzInput, setManualMzInput] = useState('726.5025');
  const [tolerance, setTolerance] = useState(() => initialIons?.channels[0]?.tolerance ?? 5);
  const [unit, setUnit] = useState<'ppm' | 'Da'>(() => initialIons?.channels[0]?.unit ?? 'ppm');
  const [aggregation, setAggregation] = useState<'sum' | 'max'>(() => initialIons?.aggregation ?? 'sum');
  const [normalization, setNormalization] = useState<string>(() => initialIons?.normalization ?? '');
  const [region, setRegion] = useState<string>(() => initialIons?.region ?? '');
  const [selectedChannel, setSelectedChannel] = useState(activeChannelIndex);
  const [plotMode, setPlotMode] = useState<SpectrumInteractionMode>('peak');
  const [rangeError, setRangeError] = useState('');

  const scope = `${projectId}:${sourceVersion}`;
  const summary = useQuery<Summary>(scope);
  const attachment = useQuery<Summary>(`${projectId}:${path}`);
  const mean = useQuery<Spectrum>(`${scope}:${meanId ?? ''}`);
  const ions = useQuery<Ions>(JSON.stringify([scope, targets, aggregation, normalization, region]));

  useEffect(() => { void summary.run(base); }, [base, summary.run]);
  useEffect(() => {
    if (summary.data) onSourceReady?.(Boolean(summary.data.available));
  }, [onSourceReady, summary.data]);

  useEffect(() => {
    setPath('');
    setEditingSource(false);
    setMeanId(undefined);
    setNormalization('');
    setRegion('');
    setRangeError('');
  }, [projectId]);

  useEffect(() => {
    setMeanId(undefined);
    setNormalization('');
    setRegion('');
  }, [sourceVersion]);

  const info = summary.data;
  const available = !!info?.available && !summary.loading && !attachment.loading;
  const needsSource = info?.available === false || !!summary.error;
  const showSourceEditor = needsSource || editingSource;

  // Auto-load the first available mean spectrum so the peak plot renders immediately.
  useEffect(() => {
    if (!available || !info?.mean_spectra.length || meanId) return;
    const preferred = info.mean_spectra.find((m) => !m.normalization_id) ?? info.mean_spectra[0];
    if (preferred) setMeanId(preferred.id);
  }, [available, info, meanId]);

  useEffect(() => {
    if (!available || !meanId) return;
    void mean.run(`${base}/mean?id=${encodeURIComponent(meanId)}`);
  }, [available, meanId, base, mean.run]);

  const activeIons = ions.data ?? initialIons ?? null;
  useEffect(() => {
    if (!activeIons?.channels.length) return;
    setSelectedChannel((current) => (current >= 0 && current < activeIons.channels.length ? current : 0));
  }, [activeIons]);

  const topMeanPeaks = useMemo(
    () => (mean.data?.mz.length ? detectTopPeaks(mean.data.mz, mean.data.intensities, 10, 1.0) : []),
    [mean.data],
  );

  const ionRows = useMemo(
    () =>
      activeIons?.spot_ids.map((id, index) => ({
        key: index,
        spot_id: id,
        x: activeIons.coordinates[index]?.[0],
        y: activeIons.coordinates[index]?.[1],
        raster: activeIons.rasters[index],
        values: activeIons.channels.map((channel) => channel.intensities[index]),
      })) ?? [],
    [activeIons],
  );
  const strongest = useMemo(() => [...ionRows].sort((a, b) => Math.max(...b.values) - Math.max(...a.values)).slice(0, 50), [ionRows]);

  const addPeakTarget = (mzVal: number) => {
    setRangeError('');
    const mz = Number(mzVal.toFixed(6));
    if (!Number.isFinite(mz) || mz <= 0) return;
    setTargets((prev) => {
      if (prev.length >= 32) return prev;
      if (prev.some((t) => Math.abs(t.mz - mz) < 1e-4 && t.tolerance === tolerance && t.unit === unit)) return prev;
      return [...prev, {mz, tolerance, unit, label: `${mz} ± ${tolerance} ${unit}`}];
    });
  };

  const addRangeTarget = (mzMin: number, mzMax: number) => {
    const bins = mean.data ? countBinsInRange(mean.data.mz, mzMin, mzMax) : 0;
    if (bins > MAX_WINDOW_BINS) {
      setRangeError(text(`区间包含 ${bins.toLocaleString()} 个分箱，超过上限 ${MAX_WINDOW_BINS}`, `Range spans ${bins.toLocaleString()} bins (max ${MAX_WINDOW_BINS})`));
      return;
    }
    setRangeError('');
    const t = rangeToIonTarget(mzMin, mzMax, mean.data?.mz);
    setTargets((prev) => (prev.length >= 32 ? prev : [...prev, {mz: t.mz, tolerance: t.tolerance, unit: 'Da', label: `[${mzMin.toFixed(3)}–${mzMax.toFixed(3)}]`}]));
  };

  const addManualTargets = () => {
    const parsed = manualMzInput.split(',').map((v) => Number(v.trim())).filter((v) => Number.isFinite(v) && v > 0);
    if (!parsed.length) return;
    setTargets((prev) => {
      const next = [...prev];
      for (const mz of parsed) {
        if (next.length >= 32) break;
        if (!next.some((t) => Math.abs(t.mz - mz) < 1e-5 && t.tolerance === tolerance && t.unit === unit)) {
          next.push({mz, tolerance, unit, label: `${mz} ± ${tolerance} ${unit}`});
        }
      }
      return next;
    });
  };

  const extractNow = async (applyImmediately: boolean) => {
    if (!available || !targets.length) return;
    const result = await ions.run(`${base}/ions`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        targets: targets.map(({mz, tolerance: tol, unit: u}) => ({mz, tolerance: tol, unit: u})),
        aggregation,
        normalization: normalization || null,
        region: region || null,
      }),
    });
    if (result && applyImmediately && canOverlay && onApplyIonHeatmap) {
      onApplyIonHeatmap(result, Math.min(selectedChannel, Math.max(0, result.channels.length - 1)));
    }
  };

  const error = (value: unknown) => (value ? <Alert type="error" showIcon message={errorText(value, language)} /> : null);

  return (
    <div className="spectra-panel">
      <div className="spectra-top-bar">
        <div className="spectra-meta-text">
          {info?.available
            ? <TranslatedText text={[
                info.filename,
                info.spot_count != null ? `${info.spot_count.toLocaleString()} ${text('个点', 'spots')}` : null,
                info.mz_min != null && info.mz_max != null ? `${info.mz_min.toFixed(0)}–${info.mz_max.toFixed(0)} m/z` : null,
              ]
                .filter(Boolean)
                .join(' · ')} />
            : <TranslatedText text={text('未关联完整 SBD 文件', 'Full SBD file not linked')} />}
        </div>
        <div className="spectra-tab-extra">
          {info?.available && !showSourceEditor && (
            <Button size="small" type="text" icon={<FolderOpenOutlined />} onClick={() => setEditingSource(true)}>
              <TranslatedText text={text('更换 SBD', 'Change SBD')} />
            </Button>
          )}
          <Button size="small" icon={<ReloadOutlined />} disabled={summary.loading || attachment.loading} onClick={() => setSourceVersion((v) => v + 1)}>
            <TranslatedText text={text('刷新', 'Refresh')} />
          </Button>
        </div>
      </div>

      {error(summary.error)}

      {showSourceEditor && (
        <div className="spectra-source-editor">
          {needsSource && (
            <Alert
              type="warning"
              showIcon
              message={<TranslatedText text={text('需要关联完整 SBD 文件', 'Full SBD file required')} />}
              description={<TranslatedText text={info?.reason ? errorText(info.reason, language) : text('请填写后端机器上完整 .sbd 文件的绝对路径。', 'Enter the absolute path to the full .sbd file on the server.')} />}
            />
          )}
          <Input
            id="spectra-source"
            size="small"
            value={path}
            disabled={attachment.loading}
            onChange={(e) => setPath(e.target.value)}
            placeholder={text('后端机器上完整 .sbd 的绝对路径', 'Absolute path to full .sbd file')}
          />
          <Space wrap>
            <Button
              size="small"
              type="primary"
              loading={attachment.loading}
              disabled={!path.trim() || summary.loading}
              onClick={async () => {
                const result = await attachment.run(`${base}/source`, {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: JSON.stringify({path: path.trim()}),
                });
                if (result) {
                  setEditingSource(false);
                  setPath('');
                  setSourceVersion((v) => v + 1);
                }
              }}
            >
              <TranslatedText text={needsSource ? text('验证并使用', 'Verify & Use') : text('验证并更换', 'Validate & Replace')} />
            </Button>
            {!needsSource && (
              <Button size="small" disabled={attachment.loading} onClick={() => { setEditingSource(false); setPath(''); }}>
                <TranslatedText text={text('取消', 'Cancel')} />
              </Button>
            )}
          </Space>
          {error(attachment.error)}
        </div>
      )}

      <section className="spectra-section is-first">
        <div className="spectra-panel-toolbar">
          <div>
            <div className="spectra-section-title"><TranslatedText text={text('平均光谱波峰图', 'Mean Spectrum Peak Explorer')} /></div>
            <div className="spectra-section-desc">
              <TranslatedText text={text('点击峰值或框选 m/z 区间加入提取通道，支持最多 32 个通道并导出全点位 CSV', 'Click peaks or brush m/z ranges to add extraction targets (up to 32 channels)')} />
            </div>
          </div>
          <Segmented
            size="small"
            value={plotMode}
            onChange={(v) => setPlotMode(v as SpectrumInteractionMode)}
            options={[
              {value: 'peak', label: <TranslatedText text={text('点选峰', 'Peak')} />},
              {value: 'range', label: <TranslatedText text={text('框选区间', 'Range')} />},
            ]}
          />
        </div>

        {info?.mean_spectra.length ? (
          <Select
            size="small"
            value={meanId}
            disabled={!available}
            placeholder={text('选择平均光谱', 'Select mean spectrum')}
            onChange={setMeanId}
            options={info.mean_spectra.map((item) => ({
              value: item.id,
              label: `${info.regions.find((r) => r.id === item.region_id)?.name ?? (item.region_id || text('全部区域', 'All regions'))} · ${info.normalizations.find((n) => n.id === item.normalization_id)?.name ?? (item.normalization_id || text('原始强度', 'Raw'))}`,
            }))}
          />
        ) : null}

        {error(mean.error)}
        {rangeError && <Alert type="warning" showIcon message={rangeError} />}

        <SpectrumPlot
          mz={mean.data?.mz ?? []}
          intensities={mean.data?.intensities ?? []}
          mode="profile"
          height={188}
          interactionMode={plotMode}
          activeWindows={targets.map((t, idx) => {
            const rad = t.unit === 'ppm' ? t.mz * t.tolerance * 1e-6 : t.tolerance;
            return {mzMin: t.mz - rad, mzMax: t.mz + rad, active: idx === selectedChannel};
          })}
          onSelectPeak={addPeakTarget}
          onSelectRange={addRangeTarget}
        />

        {(topMeanPeaks.length > 0 || mean.data) && (
          <div className="spectra-plot-footer">
            {topMeanPeaks.length > 0 && (
              <div className="spectra-peaks-list">
                <span className="spectra-peaks-label"><TranslatedText text={text('快速加峰:', 'Quick add:')} /></span>
                {topMeanPeaks.map((pk) => (
                  <button key={pk.index} type="button" className="spectrum-peak-chip" onClick={() => addPeakTarget(pk.mz)}>
                    + {formatMz(pk.mz, 4)}
                  </button>
                ))}
              </div>
            )}
            {mean.data && (
              <Button
                size="small"
                type="link"
                icon={<DownloadOutlined />}
                style={{paddingInline: 0, height: 'auto'}}
                onClick={() => downloadCsv('mean-spectrum.csv', [['mz', 'intensity'], ...mean.data!.mz.map((mz, i) => [mz, mean.data!.intensities[i]])])}
              >
                <TranslatedText text={text('导出当前平均光谱 CSV', 'Export mean spectrum CSV')} />
              </Button>
            )}
          </div>
        )}
      </section>

      <section className="spectra-section">
        <div className="spectra-panel-toolbar">
          <div>
            <div className="spectra-section-title"><TranslatedText text={text('目标离子通道与参数', 'Target Channels & Extraction')} /></div>
            <div className="spectra-section-desc">
              <TranslatedText text={text('支持单峰容差或框选区间，按归一化因子与区域提取后可一键叠加到显微画布。', 'Extract raw or normalized intensities across regions and overlay onto the microscopy canvas.')} />
            </div>
          </div>
          {targets.length > 1 && (
            <Button size="small" type="link" style={{paddingInline: 0, height: 'auto'}} onClick={() => setTargets([])}>
              <TranslatedText text={text('清空通道', 'Clear')} />
            </Button>
          )}
        </div>

        {targets.length > 0 && (
          <div className="spectra-target-list">
            {targets.map((target, idx) => (
              <div key={`${target.mz}-${idx}`} className="spectra-target-row">
                <span className="spectra-target-index">{idx + 1}</span>
                <span className="spectra-target-label">{target.label}</span>
                <button
                  type="button"
                  className="spectra-target-remove"
                  onClick={() => setTargets((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label={text('移除通道', 'Remove channel')}
                >
                  <CloseOutlined />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="spectra-add-row">
          <Input
            size="small"
            style={{flex: '1 1 160px'}}
            value={manualMzInput}
            onChange={(e) => setManualMzInput(e.target.value)}
            onPressEnter={addManualTargets}
            placeholder={text('输入 m/z（逗号分隔）', 'Enter m/z (comma-separated)')}
          />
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
            onChange={setTolerance}
            onCommit={setTolerance}
          />
          <Select size="small" style={{width: 68}} value={unit} onChange={setUnit} options={[{value: 'ppm', label: 'ppm'}, {value: 'Da', label: 'Da'}]} />
          <Button size="small" icon={<PlusOutlined />} onClick={addManualTargets}>
            <TranslatedText text={text('加入通道', 'Add')} />
          </Button>
        </div>

        <div className="spectra-target-grid">
          <div className="spectra-field">
            <span className="spectra-field-label"><TranslatedText text={text('窗口内聚合', 'Aggregation')} /></span>
            <Select size="small" value={aggregation} onChange={setAggregation} options={[{value: 'sum', label: text('求和 (Sum)', 'Sum')}, {value: 'max', label: text('最大值 (Max)', 'Max')}]} />
          </div>
          <div className="spectra-field">
            <span className="spectra-field-label"><TranslatedText text={text('归一化', 'Normalization')} /></span>
            <Select size="small" value={normalization} onChange={setNormalization} options={[{value: '', label: text('原始强度', 'Raw intensity')}, ...(info?.normalizations ?? []).map((n) => ({value: n.id, label: n.name}))]} />
          </div>
          <div className="spectra-field">
            <span className="spectra-field-label"><TranslatedText text={text('区域筛选', 'Region')} /></span>
            <Select size="small" value={region} onChange={setRegion} options={[{value: '', label: text('全部区域', 'All regions')}, ...(info?.regions ?? []).map((r) => ({value: r.id, label: `${r.name} (${r.spot_count})`}))]} />
          </div>
        </div>

        <div className="spectra-actions-row">
          <Button size="small" type="primary" icon={<HeatMapOutlined />} disabled={!available || !targets.length} loading={ions.loading} onClick={() => void extractNow(canOverlay)}>
            <TranslatedText text={canOverlay ? text('提取并叠加到画布', 'Extract & Overlay Heatmap') : text('提取离子数值', 'Extract Ion Values')} />
          </Button>
          {activeIons && (
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() =>
                downloadCsv('ion-values.csv', [
                  ['spot_id', 'x', 'y', 'raster', ...activeIons.channels.map((c, i) => `channel_${i + 1}_mz_${c.mz}_${c.tolerance}${c.unit}`), 'normalization', 'aggregation'],
                  ...ionRows.map((row) => [row.spot_id, row.x, row.y, row.raster, ...row.values, activeIons.normalization, activeIons.aggregation]),
                ])
              }
            >
              <TranslatedText text={text('下载全部点 CSV', 'Export all spots CSV')} />
            </Button>
          )}
        </div>

        {error(ions.error)}

        {activeIons && (
          <div className="spectra-results">
            <div className="spectra-results-toolbar">
              <Typography.Text type="secondary" style={{fontSize: 11}}>
                <TranslatedText text={text(`按最强通道降序预览前 50 个点（共 ${ionRows.length.toLocaleString()} 点），CSV 包含全部数据。`, `Top 50 of ${ionRows.length.toLocaleString()} points ranked by strongest channel.`)} />
              </Typography.Text>
              {onApplyIonHeatmap && (
                <div className="spectra-heatmap-controls">
                  {activeIons.channels.length > 1 && (
                    <Select
                      size="small"
                      style={{minWidth: 180}}
                      value={selectedChannel}
                      onChange={(idx) => {
                        setSelectedChannel(idx);
                        if (canOverlay) onApplyIonHeatmap(activeIons, idx);
                      }}
                      options={activeIons.channels.map((c, i) => ({
                        value: i,
                        label: `${i + 1}: m/z ${c.mz} (±${c.tolerance} ${c.unit})`,
                      }))}
                    />
                  )}
                  <Button size="small" disabled={!canOverlay} onClick={() => onApplyIonHeatmap(activeIons, selectedChannel)}>
                    <TranslatedText text={text('应用到画布', 'Apply to Canvas')} />
                  </Button>
                </div>
              )}
            </div>
            <Table
              size="small"
              pagination={false}
              scroll={{x: 'max-content'}}
              dataSource={strongest}
              columns={[
                {title: text('点 ID', 'Spot ID'), dataIndex: 'spot_id'},
                {title: 'X', dataIndex: 'x'},
                {title: 'Y', dataIndex: 'y'},
                {title: 'Raster', dataIndex: 'raster'},
                ...activeIons.channels.map((c, i) => ({
                  title: `${i + 1}: ${formatMz(c.mz, 4)}`,
                  key: `channel-${i}`,
                  render: (_: unknown, row: typeof ionRows[number]) => row.values[i],
                })),
              ]}
            />
          </div>
        )}
      </section>
    </div>
  );
}
