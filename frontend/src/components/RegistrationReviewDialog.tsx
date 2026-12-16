import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Modal, Radio, Space} from 'antd';
import {apiFetch, errorText} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import type {Project, RegistrationReview} from '../types';
import {needsRegistrationReview, registrationPreviewPath, registrationReviewSessionKey, RegistrationChoiceError, submitRegistrationChoice} from '../registrationReview';
import {InfoHint} from './InfoHint';
import './RegistrationReviewDialog.css';

function reviewGuidance(review: RegistrationReview, text: ReturnType<typeof useI18n>['t']['registrationReview']): string {
  if (!needsRegistrationReview(review)) {
    return review.selected_id ? text.guidanceConfirmed : text.guidanceResolved;
  }
  if (!review.direction_resolved && !review.integer_offset_resolved) return text.guidanceBoth;
  if (!review.direction_resolved) return text.guidanceDirection;
  return text.guidanceOffset;
}

export function RegistrationReviewDialog({projectId, review, openRequest, onUpdated}: {
  projectId: string;
  review: RegistrationReview;
  openRequest: number;
  onUpdated: (project: Project) => void;
}) {
  const {t, language} = useI18n();
  const text = t.registrationReview;
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [stale, setStale] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const seen = useRef(new Set<string>());
  const identity = `${projectId}:${review.revision}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    setSelected(review.selected_id);
    setError(undefined);
    setStale(false);
    const key = registrationReviewSessionKey(projectId, review.revision);
    if (!needsRegistrationReview(review) || seen.current.has(key)) return;
    seen.current.add(key);
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, 'seen');
    } catch { /* Session storage is only a convenience. */ }
    setOpen(true);
  }, [projectId, review.revision, review.selected_id]);

  useEffect(() => { if (openRequest > 0) setOpen(true); }, [openRequest]);

  const run = async (refresh: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    const requestIdentity = identity;
    try {
      const updated = refresh
        ? await apiFetch<Project>(`/projects/${encodeURIComponent(projectId)}`)
        : await submitRegistrationChoice(projectId, review, selected, review.revision);
      if (!alive.current || identityRef.current !== requestIdentity) return;
      if (refresh) { setSelected(undefined); setStale(false); }
      else setOpen(false);
      onUpdated(updated);
    } catch (failure) {
      if (!alive.current || identityRef.current !== requestIdentity) return;
      setError(failure);
      if (failure instanceof RegistrationChoiceError && failure.stale) setStale(true);
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };

  return <Modal
    title={<span className="registration-review-title"><span><TranslatedText text={text.title} /></span><InfoHint content={text.evidence} label={text.infoLabel} placement="bottomLeft" /></span>}
    open={open}
    width={1060}
    onCancel={() => { if (!busyRef.current) setOpen(false); }}
    closable={!busy}
    maskClosable={!busy}
    keyboard={!busy}
    footer={<Space wrap>
      <Button disabled={busy} onClick={() => setOpen(false)}><TranslatedText text={text.later} /></Button>
      {stale && <Button loading={busy} onClick={() => void run(true)}><TranslatedText text={text.reload} /></Button>}
      <Button type="primary" loading={busy} disabled={stale || !selected || selected === review.selected_id || !review.candidates.some((candidate) => candidate.id === selected)} onClick={() => void run(false)}><TranslatedText text={text.confirm} /></Button>
    </Space>}
  >
    <div className="registration-review-header-row">
      <p className="registration-review-guidance"><TranslatedText text={reviewGuidance(review, text)} /></p>
      <div className="registration-review-legend">
        <span><i className="legend-swatch legend-swatch--boundary" aria-hidden="true" /><TranslatedText text={text.legendBoundary} /></span>
        <span><i className="legend-swatch legend-swatch--spot" aria-hidden="true" /><TranslatedText text={text.legendSpots} /></span>
      </div>
    </div>
    {review.truncated && <Alert type="warning" showIcon message={<TranslatedText text={text.truncated} />} />}
    {review.candidates.length === 0 && <Alert type="info" showIcon message={<TranslatedText text={text.empty} />} />}
    <Radio.Group value={selected} disabled={busy || stale} onChange={(event) => { setSelected(event.target.value); setError(undefined); }} className="registration-review-candidates">
      {review.candidates.map((candidate, index) => <div
        className={`registration-review-candidate${selected === candidate.id ? ' is-selected' : ''}`}
        key={candidate.id}
        onClick={() => { if (!busy && !stale) { setSelected(candidate.id); setError(undefined); } }}
      >
        <div className="registration-review-candidate-head">
          <Radio value={candidate.id}><TranslatedText text={text.candidate(index + 1)} /></Radio>
          <div className="registration-review-details">
            <span><TranslatedText text={text.signs(...candidate.signs)} /></span>
            <span><TranslatedText text={text.offset(...candidate.offset)} /></span>
            <span><TranslatedText text={text.overlap((candidate.overlap_fraction * 100).toFixed(1))} /></span>
          </div>
        </div>
        <a href={registrationPreviewPath(projectId, candidate.preview)} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
          <img src={registrationPreviewPath(projectId, candidate.preview)} alt={text.candidate(index + 1)} />
        </a>
      </div>)}
    </Radio.Group>
    {busy && <Alert type="info" showIcon message={<TranslatedText text={text.saving} />} />}
    {stale && <Alert type="warning" showIcon message={<TranslatedText text={text.stale} />} />}
    {error !== undefined && !stale && <Alert type="error" showIcon message={errorText(error, language)} />}
  </Modal>;
}
