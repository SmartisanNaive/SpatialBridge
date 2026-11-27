import {useRef, useState} from 'react';
import {Alert, Button, Select} from 'antd';
import {apiFetch, errorText} from '../api';
import {useI18n} from '../i18n';
import type {Project, SpatialMapping} from '../types';

export function RegistrationEstimateControl({projectId, mapping, onApplied}: {
  projectId: string;
  mapping?: SpatialMapping;
  onApplied: (project: Project) => void;
}) {
  const {language} = useI18n();
  const zh = language === 'zh';
  const [rowOffset, setRowOffset] = useState(0);
  const [completion, setCompletion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const estimation = mapping?.estimation;
  const identity = mapping?.identity_validation;
  const eligible = mapping?.available && mapping.spot_cache && mapping.coordinate_model &&
    identity?.resolved === false && ['original_x', 'original_y'].includes(identity.cropped_axis ?? '');
  if (!eligible && !estimation?.enabled) return null;

  const apply = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError('');
    try {
      const project = await apiFetch<Project>(`/projects/${encodeURIComponent(projectId)}/registration/estimate`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({row_offset_steps: rowOffset, max_completion_steps: completion}),
      });
      onApplied(project);
    } catch (cause) {
      setError(errorText(cause, language));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  return (
    <section className="control-section">
      <div className="section-heading"><span>{zh ? '行号估计配准' : 'Estimated row registration'}</span></div>
      {estimation?.enabled ? (
        <div className="sidebar-empty-note">
          {zh
            ? `已按 ${estimation.row_offset_steps >= 0 ? '+' : ''}${estimation.row_offset_steps} 行假设启用取值，边界补全 ${estimation.max_completion_steps} 格。离子热图和导出使用估计对应关系，绝对行号仍待复核。原始配准已备份。`
            : `Values enabled with a ${estimation.row_offset_steps >= 0 ? '+' : ''}${estimation.row_offset_steps} row assumption and ${estimation.max_completion_steps} edge steps. Heatmaps and exports use estimated identities; absolute row IDs still need review. The original registration is backed up.`}
        </div>
      ) : (
        <>
          <div className="sidebar-empty-note">
            {zh
              ? `采样区域已配准，但裁切方向的绝对行号约有 ±${identity?.row_offset_uncertainty_steps ?? '?'} 行不确定性。可按行号假设恢复离子热图、点位取值和带值导出，结果会标记为估计配准。`
              : `Regions are aligned, but absolute row IDs have about ±${identity?.row_offset_uncertainty_steps ?? '?'} rows of uncertainty. Apply a row assumption to enable ion heatmaps, spot values and value exports, marked as estimated registration.`}
          </div>
          <div className="parameter-block">
            <label className="parameter-label" htmlFor="registration-row-offset">{zh ? '行号偏移' : 'Row offset'}</label>
            <Select
              id="registration-row-offset"
              aria-label={zh ? '行号偏移' : 'Row offset'}
              style={{width: '100%'}}
              value={rowOffset}
              disabled={loading}
              onChange={setRowOffset}
              options={Array.from({length: 9}, (_, i) => i - 4).map((value) => ({
                value,
                label: value === 0 ? (zh ? '0 行（沿用当前估计）' : '0 rows (keep current estimate)')
                  : `${value > 0 ? '+' : ''}${value} ${zh ? '行' : 'rows'}`,
              }))}
            />
          </div>
          <div className="parameter-block">
            <label className="parameter-label" htmlFor="registration-edge-completion">{zh ? '边界补全范围' : 'Edge completion'}</label>
            <Select
              id="registration-edge-completion"
              aria-label={zh ? '边界补全范围' : 'Edge completion'}
              style={{width: '100%'}}
              value={completion}
              disabled={loading}
              onChange={setCompletion}
              options={Array.from({length: 5}, (_, value) => ({
                value, label: value === 0 ? (zh ? '不补全' : 'No completion') : `${value} ${zh ? '个网格间距' : 'grid steps'}`,
              }))}
            />
          </div>
          <div className="sidebar-empty-note">
            {zh
              ? '正偏移将当前估计的第 r 行对应到 SBD 第 r+N 行。默认保持当前位置且不外推边界；这不会确认绝对行号。强度使用原始 SBD 测量值。应用时会备份原始配准，当前项目仅可应用一次，请核对参数后操作。'
              : 'A positive offset assigns estimated row r to SBD row r+N. Defaults keep current positions without edge extrapolation; absolute IDs remain unverified. Intensities come from the original SBD. Applying backs up the original registration and is allowed once per project; review the parameters first.'}
          </div>
          <Button type="primary" block loading={loading} onClick={() => void apply()} style={{marginTop: 12}}>
            {zh ? '应用估计配准，启用离子热图' : 'Apply estimate and enable ion heatmaps'}
          </Button>
          {error && <Alert type="error" showIcon message={error} style={{marginTop: 10}} />}
        </>
      )}
    </section>
  );
}
