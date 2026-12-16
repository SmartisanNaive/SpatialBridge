import {useEffect, useMemo, useState} from 'react';
import {Alert, Button, InputNumber, Space, Spin, Table} from 'antd';
import {apiFetch, errorText} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import {detectTopPeaks, formatMz, formatPeakIntensity} from '../spectrumUtils';
import {SpectrumPlot} from './SpectrumPlot';

type Spectrum = {spot_id: number; mz: number[]; intensities: number[]};

/** The ID is the SBD file spot ID returned by the calibrated nearest-spot API. */
export function SpotSpectrum({
  projectId,
  spotId,
  onOpenData,
}: {
  projectId: string;
  spotId: number;
  onOpenData: () => void;
}) {
  const {language} = useI18n();
  const text = (zh: string, en: string) => (language === 'zh' ? zh : en);
  const [revision, setRevision] = useState(0);
  const [selectedPeak, setSelectedPeak] = useState<{mz: number; intensity: number} | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [searchMz, setSearchMz] = useState<number | null>(null);
  const [searchTolerance, setSearchTolerance] = useState<number | null>(0.1);
  const [tablePage, setTablePage] = useState(1);
  const [state, setState] = useState<{data?: Spectrum; error?: unknown; loading: boolean}>({loading: true});

  useEffect(() => {
    const controller = new AbortController();
    setState({loading: true});
    setSelectedPeak(null);
    void apiFetch<Spectrum>(`/projects/${encodeURIComponent(projectId)}/spectra/spots/${spotId}`, {signal: controller.signal})
      .then((data) => { if (!controller.signal.aborted) setState({data, loading: false}); })
      .catch((error) => { if (!controller.signal.aborted) setState({error, loading: false}); });
    return () => controller.abort();
  }, [projectId, spotId, revision]);

  const data = state.data;
  const topPeaks = useMemo(
    () => (data?.mz.length ? detectTopPeaks(data.mz, data.intensities, 5, 0.8) : []),
    [data],
  );

  const tableRows = useMemo(() => {
    if (!data) return [];
    const tolerance = searchTolerance ?? 0.1;
    return data.mz.flatMap((mz, index) => (
      searchMz === null || (mz >= searchMz - tolerance && mz <= searchMz + tolerance)
        ? [{index, mz, intensity: data.intensities[index]}]
        : []
    ));
  }, [data, searchMz, searchTolerance]);

  useEffect(() => {
    setTablePage(1);
  }, [data, searchMz, searchTolerance]);

  const exportCsv = () => {
    if (!data) return;
    const rows = ['spot_id,mz,intensity', ...data.mz.map((mz, index) => `${data.spot_id},${mz},${data.intensities[index]}`)];
    const url = URL.createObjectURL(new Blob(['\ufeff', rows.join('\r\n')], {type: 'text/csv;charset=utf-8'}));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `spot-${data.spot_id}-spectrum.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="inspector-section spot-spectrum" data-spot-id={spotId}>
      <div className="inspector-section-head">
        <div className="inspector-label"><TranslatedText text={text('该点质谱', 'Spot mass spectrum')} /></div>
        {data && <span className="inspector-meta">{data.mz.length.toLocaleString()} <TranslatedText text={text('峰', 'peaks')} /></span>}
      </div>

      {state.loading && (
        <Space role="status">
          <Spin size="small" />
          <span className="text-xs text-muted-foreground"><TranslatedText text={text('读取该点完整光谱…', 'Reading full spot spectrum…')} /></span>
        </Space>
      )}

      {state.error != null && (
        <div className="flex flex-col gap-2">
          <Alert type="warning" showIcon message={<TranslatedText text={text('该点光谱暂不可用', 'Spot spectrum unavailable')} />} description={errorText(state.error, language)} />
          <Button size="small" onClick={onOpenData}><TranslatedText text={text('检查或关联完整 SBD', 'Check or attach full SBD')} /></Button>
        </div>
      )}

      {data && (
        <div className="flex flex-col gap-2.5">
          <SpectrumPlot
            mz={data.mz}
            intensities={data.intensities}
            mode="centroid"
            height={142}
            interactionMode="peak"
            maxTopPeakLabels={5}
            interactionHint={text('点击峰值查看强度 · 拖拽平移 · 滚轮缩放', 'Click a peak to view intensity · Drag to pan · Wheel to zoom')}
            activeWindows={selectedPeak ? [{mzMin: selectedPeak.mz - 0.05, mzMax: selectedPeak.mz + 0.05, active: true}] : []}
            onSelectPeak={(mz, intensity) => {
              setSelectedPeak({mz, intensity});
            }}
          />

          {topPeaks.length > 0 && (
            <div className="spot-peaks-row">
              <span className="spot-peaks-label"><TranslatedText text={text('主峰:', 'Peaks:')} /></span>
              {topPeaks.map((pk) => {
                const isSelected = selectedPeak !== null && Math.abs(selectedPeak.mz - pk.mz) < 1e-4;
                return (
                  <button
                    key={pk.index}
                    type="button"
                    className={`spectrum-peak-chip${isSelected ? ' is-active' : ''}`}
                    onClick={() => {
                      setSelectedPeak((prev) => (
                        prev !== null && Math.abs(prev.mz - pk.mz) < 1e-4
                          ? null
                          : {mz: pk.mz, intensity: pk.intensity}
                      ));
                    }}
                    title={isSelected
                      ? text('点击取消选中此峰', 'Click to clear selection')
                      : text('点击查看此峰强度', 'Click to view this peak’s intensity')}
                  >
                    {formatMz(pk.mz, 4)}
                  </button>
                );
              })}
            </div>
          )}

          {selectedPeak && (
            <div className="inspector-value is-selected spot-selected-peak" role="status" aria-live="polite">
              <span>m/z {formatMz(selectedPeak.mz, 5)}</span>
              <span className="spot-selected-peak-right">
                <strong><TranslatedText text={text('强度', 'Intensity')} />: {formatPeakIntensity(selectedPeak.intensity)}</strong>
                <button
                  type="button"
                  className="spot-peak-clear"
                  onClick={() => setSelectedPeak(null)}
                  aria-label={text('清除选中峰值', 'Clear selected peak')}
                  title={text('清除选中峰值', 'Clear selected peak')}
                >
                  ×
                </button>
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <Button size="small" onClick={() => setShowTable((v) => !v)}>
              <TranslatedText text={showTable ? text('收起峰值检索', 'Hide peak search') : text('检索峰值', 'Search peaks')} />
            </Button>
            <div className="flex items-center gap-1">
              <Button size="small" onClick={exportCsv}><TranslatedText text={text('导出 CSV', 'CSV')} /></Button>
              <Button size="small" type="link" disabled={state.loading} onClick={() => setRevision((v) => v + 1)}>
                <TranslatedText text={text('刷新', 'Reload')} />
              </Button>
            </div>
          </div>

          {showTable && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <InputNumber<number>
                  size="small"
                  min={0}
                  value={searchMz}
                  onChange={setSearchMz}
                  placeholder={text('输入 m/z', 'Enter m/z')}
                  aria-label={text('检索 m/z', 'Search m/z')}
                  style={{flex: '1 1 120px', minWidth: 0}}
                />
                <InputNumber<number>
                  size="small"
                  min={0}
                  step={0.01}
                  value={searchTolerance}
                  onChange={setSearchTolerance}
                  onBlur={() => setSearchTolerance((value) => value ?? 0.1)}
                  addonBefore="±"
                  addonAfter="Da"
                  aria-label={text('m/z 检索容差（Da）', 'm/z search tolerance (Da)')}
                  style={{flex: '1 1 140px', minWidth: 0}}
                />
                <Button size="small" disabled={searchMz === null} onClick={() => setSearchMz(null)}>
                  <TranslatedText text={text('清除', 'Clear')} />
                </Button>
              </div>
              <span className="inspector-meta" role="status" aria-live="polite">
                <TranslatedText text={text('匹配', 'Matches')} />: {tableRows.length.toLocaleString()} / {data.mz.length.toLocaleString()}
              </span>
              <Table
                size="small"
                rowKey="index"
                dataSource={tableRows}
                locale={{emptyText: text('该范围内没有峰，请调整 m/z 或容差', 'No peaks in this range. Adjust m/z or tolerance.')}}
                pagination={{current: tablePage, onChange: setTablePage, pageSize: 8, showSizeChanger: false, simple: true, size: 'small'}}
                columns={[
                  {title: 'm/z', dataIndex: 'mz', render: (value: number, row) => (
                    <Button size="small" type="link" style={{padding: 0}} title={String(value)} onClick={() => setSelectedPeak({mz: row.mz, intensity: row.intensity})}>
                      {value.toFixed(6)}
                    </Button>
                  )},
                  {title: text('强度', 'Intensity'), dataIndex: 'intensity', sorter: (a, b) => a.intensity - b.intensity},
                ]}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
