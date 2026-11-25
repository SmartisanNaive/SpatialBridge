import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Alert, Button as AntButton, Descriptions, Input, Select, Space, Table, Typography} from 'antd';
import {HeatMapOutlined} from '@ant-design/icons';
import {Crosshair, Download, FolderInput, Plus, RefreshCw, ScanLine, Trash2} from 'lucide-react';
import {apiFetch, errorText} from '../api';
import {useI18n} from '../i18n';
import type {IonExtractionResult} from '../ionHeatmap';
import {countBinsInRange, detectTopPeaks, formatMz, rangeToIonTarget} from '../spectrumUtils';
import ScrubField from './ScrubField';
import SpotlightCard from './SpotlightCard';
import {SpectrumPlot, type SpectrumInteractionMode} from './SpectrumPlot';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {Separator} from '@/components/ui/separator';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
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
  const [spotId, setSpotId] = useState('');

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
  const spot = useQuery<Spectrum>(`${scope}:${spotId}`);
  const ions = useQuery<Ions>(JSON.stringify([scope, targets, aggregation, normalization, region]));

  useEffect(() => { void summary.run(base); }, [base, summary.run]);
  useEffect(() => {
    if (summary.data) onSourceReady?.(Boolean(summary.data.available));
  }, [onSourceReady, summary.data]);

  useEffect(() => {
    setPath('');
    setEditingSource(false);
    setMeanId(undefined);
    setSpotId('');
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

  const validSpot = /^\d+$/.test(spotId.trim()) && Number.isSafeInteger(Number(spotId));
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
      <Tabs defaultValue={needsSource ? 'source' : 'extract'}>
        <div className="spectra-panel-toolbar">
          <TabsList>
            <TabsTrigger value="extract">{text('波峰图与批量提取', 'Spectrum & Extraction')}</TabsTrigger>
            <TabsTrigger value="source">{text('单点查询与 SBD 源', 'Spot Lookup & Source')}</TabsTrigger>
          </TabsList>
          <div className="flex items-center gap-2">
            {info?.available && <Badge variant="secondary">{info.spot_count?.toLocaleString()} spots</Badge>}
            <Button variant="outline" size="xs" disabled={summary.loading || attachment.loading} onClick={() => setSourceVersion((v) => v + 1)}>
              <RefreshCw data-icon="inline-start" />
              {text('刷新', 'Refresh')}
            </Button>
          </div>
        </div>

        <TabsContent value="extract" className="flex flex-col gap-4 mt-3">
          {error(summary.error)}
          {needsSource && (
            <Alert
              type="warning"
              showIcon
              message={text('需要关联完整 SBD 文件', 'Full SBD file required')}
              description={info?.reason ?? text('请在「单点查询与 SBD 源」标签中关联完整 SBD 路径。', 'Attach the full SBD file path in the Source tab.')}
            />
          )}

          <SpotlightCard theme="light" spotlightColor="rgba(45, 106, 91, 0.12)" className="spectra-card">
            <div className="flex flex-col gap-3">
              <div className="spectra-panel-toolbar">
                <div>
                  <div className="text-[13.5px] font-medium text-foreground">{text('平均光谱波峰图', 'Mean Spectrum Peak Explorer')}</div>
                  <div className="text-[11.5px] text-muted-foreground">
                    {text('点击峰值或框选 m/z 区间加入提取通道，支持最多 32 个通道并导出全点位 CSV', 'Click peaks or brush m/z ranges to add extraction targets (up to 32 channels)')}
                  </div>
                </div>
                <ToggleGroup
                  type="single"
                  size="xs"
                  variant="outline"
                  value={plotMode}
                  onValueChange={(v) => { if (v) setPlotMode(v as SpectrumInteractionMode); }}
                >
                  <ToggleGroupItem value="peak">
                    <Crosshair data-icon="inline-start" />
                    {text('点选峰', 'Peak')}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="range">
                    <ScanLine data-icon="inline-start" />
                    {text('框选区间', 'Range')}
                  </ToggleGroupItem>
                </ToggleGroup>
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

              {topMeanPeaks.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">{text('快速加峰:', 'Quick add:')}</span>
                  {topMeanPeaks.map((pk) => (
                    <button key={pk.index} type="button" className="spectrum-peak-chip" onClick={() => addPeakTarget(pk.mz)}>
                      + {formatMz(pk.mz, 4)}
                    </button>
                  ))}
                </div>
              )}

              {mean.data && (
                <div className="flex justify-end">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => downloadCsv('mean-spectrum.csv', [['mz', 'intensity'], ...mean.data!.mz.map((mz, i) => [mz, mean.data!.intensities[i]])])}
                  >
                    <Download data-icon="inline-start" />
                    {text('导出当前平均光谱 CSV', 'Export mean spectrum CSV')}
                  </Button>
                </div>
              )}
            </div>
          </SpotlightCard>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-[13.5px] font-medium">{text('目标离子通道与参数', 'Target Channels & Extraction')}</CardTitle>
              <CardDescription className="text-[11.5px]">
                {text('支持单峰容差或框选区间，按归一化因子与区域提取后可一键叠加到显微画布。', 'Extract raw or normalized intensities across regions and overlay onto the microscopy canvas.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="spectra-target-pills">
                {targets.map((target, idx) => (
                  <Badge key={`${target.mz}-${idx}`} variant="secondary" className="gap-1.5 py-1 pr-1.5">
                    <span>{idx + 1}. {target.label}</span>
                    <button
                      type="button"
                      className="inline-flex items-center rounded-full hover:text-destructive"
                      style={{background: 'transparent', border: 0, cursor: 'pointer', padding: 0}}
                      onClick={() => setTargets((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={text('移除通道', 'Remove channel')}
                    >
                      <Trash2 size={11} />
                    </button>
                  </Badge>
                ))}
                {targets.length > 1 && (
                  <Button variant="ghost" size="xs" onClick={() => setTargets([])}>
                    {text('清空', 'Clear')}
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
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
                  chipColor="#edf5f1"
                  onChange={setTolerance}
                  onCommit={setTolerance}
                />
                <Select size="small" style={{width: 68}} value={unit} onChange={setUnit} options={[{value: 'ppm', label: 'ppm'}, {value: 'Da', label: 'Da'}]} />
                <Button variant="outline" size="xs" onClick={addManualTargets}>
                  <Plus data-icon="inline-start" />
                  {text('加入通道', 'Add')}
                </Button>
              </div>

              <div className="spectra-target-grid">
                <div className="spectra-field">
                  <span className="spectra-field-label">{text('窗口内聚合', 'Aggregation')}</span>
                  <Select size="small" value={aggregation} onChange={setAggregation} options={[{value: 'sum', label: text('求和 (Sum)', 'Sum')}, {value: 'max', label: text('最大值 (Max)', 'Max')}]} />
                </div>
                <div className="spectra-field">
                  <span className="spectra-field-label">{text('归一化', 'Normalization')}</span>
                  <Select size="small" value={normalization} onChange={setNormalization} options={[{value: '', label: text('原始强度', 'Raw intensity')}, ...(info?.normalizations ?? []).map((n) => ({value: n.id, label: n.name}))]} />
                </div>
                <div className="spectra-field">
                  <span className="spectra-field-label">{text('区域筛选', 'Region')}</span>
                  <Select size="small" value={region} onChange={setRegion} options={[{value: '', label: text('全部区域', 'All regions')}, ...(info?.regions ?? []).map((r) => ({value: r.id, label: `${r.name} (${r.spot_count})`}))]} />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <AntButton type="primary" icon={<HeatMapOutlined />} disabled={!available || !targets.length} loading={ions.loading} onClick={() => void extractNow(canOverlay)}>
                  {canOverlay ? text('提取并叠加到画布', 'Extract & Overlay Heatmap') : text('提取离子数值', 'Extract Ion Values')}
                </AntButton>
                {activeIons && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      downloadCsv('ion-values.csv', [
                        ['spot_id', 'x', 'y', 'raster', ...activeIons.channels.map((c, i) => `channel_${i + 1}_mz_${c.mz}_${c.tolerance}${c.unit}`), 'normalization', 'aggregation'],
                        ...ionRows.map((row) => [row.spot_id, row.x, row.y, row.raster, ...row.values, activeIons.normalization, activeIons.aggregation]),
                      ])
                    }
                  >
                    <Download data-icon="inline-start" />
                    {text('下载全部点 CSV', 'Export all spots CSV')}
                  </Button>
                )}
              </div>

              {error(ions.error)}

              {activeIons && (
                <>
                  <Separator />
                  {onApplyIonHeatmap && (
                    <div className="spectra-heatmap-bar">
                      {activeIons.channels.length > 1 && (
                        <Select
                          size="small"
                          value={selectedChannel}
                          onChange={setSelectedChannel}
                          options={activeIons.channels.map((c, i) => ({
                            value: i,
                            label: `${i + 1}: m/z ${c.mz} (±${c.tolerance} ${c.unit})`,
                          }))}
                        />
                      )}
                      <Button size="sm" disabled={!canOverlay} onClick={() => onApplyIonHeatmap(activeIons, selectedChannel)}>
                        {text('应用选中通道到画布', 'Apply Channel to Canvas')}
                      </Button>
                    </div>
                  )}
                  <Typography.Text type="secondary" style={{fontSize: 11}}>
                    {text(`按最强通道降序预览前 50 个点（共 ${ionRows.length.toLocaleString()} 点），CSV 包含全部数据。`, `Top 50 of ${ionRows.length.toLocaleString()} points ranked by strongest channel.`)}
                  </Typography.Text>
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
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="source" className="flex flex-col gap-4 mt-3">
          <SpotlightCard theme="light" spotlightColor="rgba(45, 106, 91, 0.12)" className="spectra-card">
            <div className="flex flex-col gap-3">
              <div className="spectra-panel-toolbar">
                <div className="text-sm font-semibold">{text('SBD 文件状态与路径关联', 'SBD File Status & Source')}</div>
                {info?.available && !showSourceEditor && (
                  <Button variant="outline" size="xs" onClick={() => setEditingSource(true)}>
                    <FolderInput data-icon="inline-start" />
                    {text('更换文件', 'Change file')}
                  </Button>
                )}
              </div>
              {info && (
                <>
                  <Alert type={info.available ? 'success' : 'warning'} showIcon message={info.available ? text('已关联完整 SBD', 'Full SBD linked') : text('需要补充完整 SBD', 'Full SBD needed')} description={info.reason} />
                  {info.available && (
                    <Descriptions
                      column={2}
                      size="small"
                      items={[
                        {key: 'file', label: text('文件', 'File'), children: info.filename ?? '—'},
                        {key: 'spots', label: text('点位 / 分箱', 'Spots / Bins'), children: `${info.spot_count?.toLocaleString() ?? '—'} / ${info.mz_count?.toLocaleString() ?? '—'}`},
                        {key: 'range', label: text('m/z 范围', 'm/z range'), children: `${info.mz_min?.toFixed(2) ?? '—'} – ${info.mz_max?.toFixed(2) ?? '—'}`},
                        {key: 'spot', label: text('单点光谱', 'Spot spectra'), children: info.spot_spectra_available ? text('可用', 'Available') : text('不可用', 'Unavailable')},
                      ]}
                    />
                  )}
                </>
              )}
              {showSourceEditor && (
                <div className="flex flex-col gap-2">
                  <Input id="spectra-source" value={path} disabled={attachment.loading} onChange={(e) => setPath(e.target.value)} placeholder={text('后端机器上完整 .sbd 的绝对路径', 'Absolute path to full .sbd file')} />
                  <Space wrap>
                    <AntButton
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
                      {needsSource ? text('验证并使用', 'Verify & Use') : text('验证并更换', 'Validate & Replace')}
                    </AntButton>
                    {!needsSource && (
                      <AntButton disabled={attachment.loading} onClick={() => { setEditingSource(false); setPath(''); }}>
                        {text('取消', 'Cancel')}
                      </AntButton>
                    )}
                  </Space>
                  {error(attachment.error)}
                </div>
              )}
            </div>
          </SpotlightCard>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">{text('按点位 ID 查询单点光谱', 'Spot Spectrum Lookup')}</CardTitle>
              <CardDescription className="text-xs">
                {text('也可以直接在组织画布上放大后点击任意采样点查看该点波峰图。', 'You can also click any spot directly on the zoomed tissue canvas.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Input
                  value={spotId}
                  onChange={(e) => setSpotId(e.target.value)}
                  inputMode="numeric"
                  placeholder={text('输入点位 ID（从 0 开始）', 'Enter spot ID (0-based)')}
                  onPressEnter={() => { if (available && info?.spot_spectra_available && validSpot) void spot.run(`${base}/spots/${Number(spotId)}`); }}
                />
                <AntButton type="primary" disabled={!available || !info?.spot_spectra_available || !validSpot} loading={spot.loading} onClick={() => void spot.run(`${base}/spots/${Number(spotId)}`)}>
                  {text('查询', 'Query')}
                </AntButton>
              </div>
              {error(spot.error)}
              {spot.data && (
                <div className="flex flex-col gap-2">
                  <SpectrumPlot
                    mz={spot.data.mz}
                    intensities={spot.data.intensities}
                    mode="centroid"
                    height={160}
                    interactionMode="peak"
                    onSelectPeak={(mz) => addPeakTarget(mz)}
                  />
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{text(`共 ${spot.data.mz.length.toLocaleString()} 个质心峰 · 点击峰可加入提取通道`, `${spot.data.mz.length.toLocaleString()} centroid peaks · click to add`)}</span>
                    <Button variant="outline" size="xs" onClick={() => downloadCsv(`spot-${spotId}.csv`, [['mz', 'intensity'], ...spot.data!.mz.map((mz, i) => [mz, spot.data!.intensities[i]])])}>
                      <Download data-icon="inline-start" />
                      CSV
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
