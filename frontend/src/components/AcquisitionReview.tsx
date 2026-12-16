import {Button, Spin} from 'antd';
import {TranslatedText, useI18n} from '../i18n';
import {formatPoint} from '../planning';
import type {PlanProjection, TargetPlan} from '../types';

interface Props {
  plan: TargetPlan;
  data?: PlanProjection;
  outside: number[];
  selected: number;
  locate: (index: number) => void;
  onSetBeam?: () => void;
}

export function AcquisitionReview({plan, data, outside, selected, locate, onSetBeam}: Props) {
  const {t: {planning: text}} = useI18n();
  const target = plan.targets[selected];
  const count = plan.targets.filter((row) => row.enabled).length;
  const checks = [
    {label: text.outside, indices: outside},
    {label: text.invalidCount, indices: data?.invalidRegions},
    {label: text.beamConflicts, indices: plan.diameter ? data?.overlaps : undefined, hint: !plan.diameter ? text.noBeam : undefined},
  ];
  return (
    <>
      <h3 className="plan-card-title"><TranslatedText text={text.enabledCount} /> · {count} / {plan.targets.length}</h3>
      {!data ? <Spin size="small" /> : checks.map(({label, indices, hint}) => (
        <div key={label} className="plan-check-result">
          <span><TranslatedText text={label} /></span>
          {indices?.length ? (
            <Button size="small" danger onClick={() => locate(indices[(indices.indexOf(selected) + 1) % indices.length])}>
              {indices.length} · <TranslatedText text={text.locateTarget} /> →
            </Button>
          ) : hint && onSetBeam ? (
            <button type="button" className="plan-inline-link-btn" onClick={onSetBeam}>
              <TranslatedText text={hint} /> →
            </button>
          ) : (
            <b title={hint} className={hint ? 'plan-muted-val' : undefined}>
              {indices !== undefined ? indices.length : (hint ? <TranslatedText text={hint} /> : '—')}
            </b>
          )}
        </div>
      ))}
      {target?.enabled && data && (
        <>
          <hr className="plan-divider" />
          <div className="plan-kv-grid">
            <strong>{plan.prefix}{String(target.id).padStart(4, '0')}</strong>
            <code>{target.name || target.group || '—'}</code>
            <span><TranslatedText text={text.stageCoordsLabel} /></span><code>{formatPoint(data.stage[selected], 2)}</code>
          </div>
        </>
      )}
    </>
  );
}
