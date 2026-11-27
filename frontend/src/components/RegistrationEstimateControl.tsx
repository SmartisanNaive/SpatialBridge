import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Select} from 'antd';
import {ArrowDownOutlined, ArrowUpOutlined} from '@ant-design/icons';
import {apiFetch, errorText} from '../api';
import {useI18n} from '../i18n';
import type {Project, SpatialMapping} from '../types';

export function RegistrationEstimateControl({projectId, mapping, upwardOffsetSign, onApplied}: {
  projectId: string;
  mapping?: SpatialMapping;
  upwardOffsetSign: number | null;
  onApplied: (project: Project) => void;
}) {
  const {language} = useI18n();
  const zh = language === 'zh';
  const estimation = mapping?.estimation;
  const currentOffset = estimation?.row_offset_steps ?? 0;
  const currentCompletion = estimation?.max_completion_steps ?? 0;
  const [rowOffset, setRowOffset] = useState(currentOffset);
  const [completion, setCompletion] = useState(currentCompletion);
  const [steps, setSteps] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  useEffect(() => {
    setRowOffset(currentOffset);
    setCompletion(currentCompletion);
  }, [projectId, currentOffset, currentCompletion]);
  const identity = mapping?.identity_validation;
  const eligible = mapping?.available && mapping.spot_cache && mapping.coordinate_model &&
    identity?.resolved === false && ['original_x', 'original_y'].includes(identity.cropped_axis ?? '');
  if (!eligible && !estimation?.enabled) return null;

  const apply = async (offset: number) => {
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError('');
    try {
      const project = await apiFetch<Project>(`/projects/${encodeURIComponent(projectId)}/registration/estimate`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({row_offset_steps: offset, max_completion_steps: completion}),
      });
      onApplied(project);
    } catch (cause) {
      setError(errorText(cause, language));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };
  const upOffset = currentOffset + (upwardOffsetSign ?? 0) * steps;
  const downOffset = currentOffset - (upwardOffsetSign ?? 0) * steps;
  const canMove = (offset: number) => !loading && upwardOffsetSign !== null && offset >= -4 && offset <= 4;

  return (
    <section className="control-section">
      <div className="section-heading"><span>{zh ? '行号估计配准' : 'Estimated row registration'}</span></div>
      <div className="sidebar-empty-note">
        {estimation?.enabled
          ? (zh
            ? `当前行偏移 ${currentOffset >= 0 ? '+' : ''}${currentOffset} 行，边界补全 ${currentCompletion} 格。`
            : `Current row offset ${currentOffset >= 0 ? '+' : ''}${currentOffset}, edge completion ${currentCompletion} steps.`)
          : (zh ? '调整行偏移，即可启用离子热图、点位取值和导出。' : 'Adjust the row offset to enable ion heatmaps, spot values and exports.')}
      </div>
      <div className="parameter-block">
        <label className="parameter-label" htmlFor="registration-move-steps">{zh ? '每次移动' : 'Move by'}</label>
        <Select
          id="registration-move-steps"
          aria-label={zh ? '每次移动行数' : 'Rows per move'}
          style={{width: '100%'}}
          value={steps}
          disabled={loading}
          onChange={setSteps}
          options={[1, 2, 3, 4].map((value) => ({value, label: `${value} ${zh ? '行' : 'rows'}`}))}
        />
        <div style={{display: 'flex', gap: 8, marginTop: 8}}>
          <Button block icon={<ArrowUpOutlined />} disabled={!canMove(upOffset)} onClick={() => void apply(upOffset)}>
            {zh ? '上移' : 'Move up'}
          </Button>
          <Button block icon={<ArrowDownOutlined />} disabled={!canMove(downOffset)} onClick={() => void apply(downOffset)}>
            {zh ? '下移' : 'Move down'}
          </Button>
        </div>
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
            value, label: `${value > 0 ? '+' : ''}${value} ${zh ? '行' : 'rows'}`,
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
        {zh ? '点击上下移动后立即更新，累计行偏移范围为 −4 至 +4 行。' : 'Each move updates immediately. Total row offset: −4 to +4 rows.'}
      </div>
      <Button type="primary" block loading={loading} onClick={() => void apply(rowOffset)} style={{marginTop: 12}}>
        {zh ? (estimation?.enabled ? '应用偏移设置' : '应用估计配准，启用离子热图') : (estimation?.enabled ? 'Apply offset settings' : 'Apply estimate and enable ion heatmaps')}
      </Button>
      {error && <Alert type="error" showIcon message={error} style={{marginTop: 10}} />}
    </section>
  );
}
