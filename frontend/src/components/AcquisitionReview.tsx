import {Alert, Button, Spin} from 'antd';
import {useI18n} from '../i18n';
import {formatPoint} from '../planning';
import type {PlanProjection, TargetPlan} from '../types';

interface Props {
  plan: TargetPlan;
  data?: PlanProjection;
  outside: number[];
  selected: number;
  locate: (index: number) => void;
}

export function AcquisitionReview({plan, data, outside, selected, locate}: Props) {
  const {t: {planning: text}} = useI18n();
  const target = plan.targets[selected];
  const count = plan.targets.filter((row) => row.enabled).length;
  const checks = [
    {label: text.outside, indices: outside},
    {label: text.invalidCount, indices: data?.invalidRegions},
    {label: text.beamConflicts, indices: plan.diameter ? data?.overlaps : undefined},
  ];
  return (
    <>
      <strong>{text.enabledCount} · {count} / {plan.targets.length}</strong>
      {!data ? <Spin size="small" /> : checks.map(({label, indices}) => (
        <div key={label} className="plan-check-result">
          <span>{label}</span>
          {indices?.length ? (
            <Button size="small" danger onClick={() => locate(indices[(indices.indexOf(selected) + 1) % indices.length])}>
              {indices.length} · {text.locateTarget} →
            </Button>
          ) : <b>{indices?.length ?? '—'}</b>}
        </div>
      ))}
      {!plan.diameter && <small>{text.noBeam}</small>}
      {!plan.raster && <Alert type="info" message={text.noStep} />}
      {target?.enabled && data && (
        <div className="plan-kv-grid">
          <strong>{plan.prefix}{String(target.id).padStart(4, '0')}</strong>
          <code>{target.name || target.group}</code>
          <span>{text.stageCoordsLabel}</span><code>{formatPoint(data.stage[selected], 2)}</code>
        </div>
      )}
    </>
  );
}
