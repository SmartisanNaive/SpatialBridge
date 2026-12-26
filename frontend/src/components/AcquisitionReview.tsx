import {Button, Spin} from 'antd';
import {TranslatedText, useI18n} from '../i18n';
import {formatPoint, resolveExportReviewIndex} from '../planning';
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
  const count = plan.targets.filter((row) => row.enabled).length;
  const grid = plan.strategy !== 'single';
  const stats = data?.regionStats;
  const reviewIndex = resolveExportReviewIndex(plan.targets, selected);
  const review = plan.targets[reviewIndex];
  const checks = [
    {label: grid ? text.gridBounds : text.outside, indices: outside},
    {label: text.invalidCount, indices: data?.invalidRegions},
    ...(grid ? [{label: text.gridSmall, indices: data?.clippedGrids}, {label: text.gridLowSpots, indices: data?.lowSpotGrids}] : []),
    {label: grid ? text.gridConflicts : text.beamConflicts, indices: grid || plan.diameter ? data?.overlaps : undefined, hint: !grid && !plan.diameter ? text.noBeam : undefined},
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
      {review && data && (
        <>
          <hr className="plan-divider" />
          <div className="plan-kv-grid">
            <strong>{plan.prefix}{String(review.id).padStart(4, '0')}</strong>
            <code>{review.name || review.group || '—'}</code>
            <span><TranslatedText text={text.stageCoordsLabel} /></span><code>{formatPoint(data.stage[reviewIndex], 2)}</code>
            {stats && <>
              <span>{text.roundedSize}</span><code>{stats.dimensions[reviewIndex].map((n) => n.toFixed(2)).join(' × ')} µm</code>
              <span>{text.centerShift}</span><code>{stats.centerShift[reviewIndex].toFixed(2)} µm</code>
              <span>{text.areaError}</span>
              <code className={Math.abs(stats.areaError[reviewIndex]) >= 10 ? 'is-warn' : undefined}>
                {stats.areaError[reviewIndex].toFixed(2)}%
              </code>
              <span>{text.estimatedSpots}</span>
              <code className={stats.estimatedSpots[reviewIndex] < 8.5 - 1e-9 ? 'is-warn' : undefined}>
                ≈ {stats.estimatedSpots[reviewIndex].toFixed(2)}
              </code>
            </>}
          </div>
        </>
      )}
    </>
  );
}
