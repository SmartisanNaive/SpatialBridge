import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Modal, Radio, Space, Typography} from 'antd';
import {apiFetch, errorText} from '../api';
import {useI18n} from '../i18n';
import type {Project, RegistrationReview} from '../types';
import {needsRegistrationReview, registrationPreviewPath, registrationReviewSessionKey, RegistrationChoiceError, submitRegistrationChoice} from '../registrationReview';
import './RegistrationReviewDialog.css';

export function RegistrationReviewStatus({review}: {review: RegistrationReview}) {
  const {t} = useI18n();
  const text = t.registrationReview;
  return <Space wrap className="registration-review-status">
    <Typography.Text>{review.direction_resolved ? text.directionResolved : text.directionPending}</Typography.Text>
    <Typography.Text>{review.integer_offset_resolved ? text.offsetResolved : text.offsetPending}</Typography.Text>
    <Typography.Text type={review.geometry_passed ? 'success' : 'warning'}>{review.geometry_passed ? text.geometryPassed : text.geometryFailed}</Typography.Text>
    {review.selected_id && <Typography.Text>{text.userConfirmed}</Typography.Text>}
  </Space>;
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

  return <Modal title={text.title} open={open} width={1000} onCancel={() => { if (!busyRef.current) setOpen(false); }}
    closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<Space wrap>
      <Button disabled={busy} onClick={() => setOpen(false)}>{text.later}</Button>
      {stale && <Button loading={busy} onClick={() => void run(true)}>{text.reload}</Button>}
      <Button type="primary" loading={busy} disabled={stale || !selected || selected === review.selected_id || !review.candidates.some((candidate) => candidate.id === selected)} onClick={() => void run(false)}>{text.confirm}</Button>
    </Space>}>
    <p>{needsRegistrationReview(review) ? text.guidance : text.evidence}</p>
    <RegistrationReviewStatus review={review} />
    <p className="registration-review-evidence">{text.evidence}</p>
    {review.truncated && <Alert type="warning" showIcon message={text.truncated} />}
    {review.candidates.length === 0 && <Alert type="info" showIcon message={text.empty} />}
    <Radio.Group value={selected} disabled={busy || stale} onChange={(event) => { setSelected(event.target.value); setError(undefined); }} className="registration-review-candidates">
      {review.candidates.map((candidate, index) => <div className={`registration-review-candidate${selected === candidate.id ? ' is-selected' : ''}`} key={candidate.id}>
        <Radio value={candidate.id}>{text.candidate(index + 1)}</Radio>
        <div className="registration-review-details">
          <span>{text.signs(...candidate.signs)}</span>
          <span>{text.offset(...candidate.offset)}</span>
          <span>{text.overlap((candidate.overlap_fraction * 100).toFixed(1))}</span>
        </div>
        <a href={registrationPreviewPath(projectId, candidate.preview)} target="_blank" rel="noreferrer">
          <img src={registrationPreviewPath(projectId, candidate.preview)} alt={text.candidate(index + 1)} />
        </a>
      </div>)}
    </Radio.Group>
    {busy && <Alert type="info" showIcon message={text.saving} />}
    {stale && <Alert type="warning" showIcon message={text.stale} />}
    {error !== undefined && !stale && <Alert type="error" showIcon message={errorText(error, language)} />}
  </Modal>;
}
