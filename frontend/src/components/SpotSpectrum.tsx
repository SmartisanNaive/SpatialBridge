import {useEffect, useMemo, useState} from 'react';
import {Alert, Button, Space, Spin, Table} from 'antd';
import {HeatMapOutlined} from '@ant-design/icons';
import {apiFetch, errorText} from '../api';
import {useI18n} from '../i18n';
import {formatIntensity} from '../ionHeatmap';
import {detectTopPeaks, formatMz} from '../spectrumUtils';
import {SpectrumPlot} from './SpectrumPlot';

type Spectrum = {spot_id: number; mz: number[]; intensities: number[]};

/** The ID is the SBD file spot ID returned by the calibrated nearest-spot API. */
export function SpotSpectrum({
  projectId,
  spotId,
  canOverlay = false,
  onMapPeak,
  onOpenData,
}: {
  projectId: string;
  spotId: number;
  canOverlay?: boolean;
  onMapPeak?: (mz: number) => void;
  onOpenData: () => void;
}) {
  const {language} = useI18n();
  const text = (zh: string, en: string) => (language === 'zh' ? zh : en);
  const [revision, setRevision] = useState(0);
  const [selectedPeak, setSelectedPeak] = useState<{mz: number; intensity: number} | null>(null);
  const [showTable, setShowTable] = useState(false);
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
        <div className="inspector-label">{text('该点质谱', 'Spot mass spectrum')}</div>
        {data && <span className="inspector-meta">{data.mz.length.toLocaleString()} {text('峰', 'peaks')}</span>}
      </div>

      {state.loading && (
        <Space role="status">
          <Spin size="small" />
          <span className="text-xs text-muted-foreground">{text('读取该点完整光谱…', 'Reading full spot spectrum…')}</span>
        </Space>
      )}

      {state.error != null && (
        <div className="flex flex-col gap-2">
          <Alert type="warning" showIcon message={text('该点光谱暂不可用', 'Spot spectrum unavailable')} description={errorText(state.error, language)} />
          <Button size="small" onClick={onOpenData}>{text('检查或关联完整 SBD', 'Check or attach full SBD')}</Button>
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
            activeWindows={selectedPeak ? [{mzMin: selectedPeak.mz - 0.05, mzMax: selectedPeak.mz + 0.05, active: true}] : []}
            onSelectPeak={(mz, intensity) => {
              setSelectedPeak({mz, intensity});
              if (canOverlay) onMapPeak?.(mz);
            }}
          />

          {topPeaks.length > 0 && (
            <div className="spot-peaks-row">
              <span className="spot-peaks-label">{text('主峰:', 'Peaks:')}</span>
              {topPeaks.map((pk) => (
                <button
                  key={pk.index}
                  type="button"
                  className={`spectrum-peak-chip${selectedPeak && Math.abs(selectedPeak.mz - pk.mz) < 1e-4 ? ' is-active' : ''}`}
                  onClick={() => {
                    setSelectedPeak({mz: pk.mz, intensity: pk.intensity});
                    if (canOverlay) onMapPeak?.(pk.mz);
                  }}
                  title={text('点击生成此峰全组织热图', 'Click to map this peak across tissue')}
                >
                  {formatMz(pk.mz, 4)}
                </button>
              ))}
            </div>
          )}

          {selectedPeak && (
            <div className="inspector-value is-selected">
              <span>
                m/z {formatMz(selectedPeak.mz, 5)} · {formatIntensity(selectedPeak.intensity)}
              </span>
              {canOverlay && onMapPeak && (
                <Button size="small" type="link" icon={<HeatMapOutlined />} style={{height: 'auto', padding: 0}} onClick={() => onMapPeak(selectedPeak.mz)}>
                  {text('画热图', 'Map')}
                </Button>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <Button size="small" onClick={() => setShowTable((v) => !v)}>
              {showTable ? text('收起明细表', 'Hide table') : text('查看峰值表', 'Peak table')}
            </Button>
            <div className="flex items-center gap-1">
              <Button size="small" onClick={exportCsv}>{text('导出 CSV', 'CSV')}</Button>
              <Button size="small" type="link" disabled={state.loading} onClick={() => setRevision((v) => v + 1)}>
                {text('刷新', 'Reload')}
              </Button>
            </div>
          </div>

          {showTable && (
            <Table
              size="small"
              rowKey="index"
              dataSource={data.mz.map((mz, index) => ({index, mz, intensity: data.intensities[index]}))}
              pagination={{defaultPageSize: 8, showSizeChanger: false, simple: true, size: 'small'}}
              columns={[
                {title: 'm/z', dataIndex: 'mz', render: (value: number) => <span title={String(value)}>{value.toFixed(6)}</span>},
                {title: text('强度', 'Intensity'), dataIndex: 'intensity', sorter: (a, b) => a.intensity - b.intensity},
              ]}
            />
          )}
        </div>
      )}
    </div>
  );
}
