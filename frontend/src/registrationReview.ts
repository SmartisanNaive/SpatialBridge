import {apiUrl} from './api';
import type {Project, RegistrationReview} from './types';

export function needsRegistrationReview(review?: RegistrationReview): boolean {
  return Boolean(review && !review.selected_id && (!review.direction_resolved || !review.integer_offset_resolved));
}

export function registrationChoice(review: RegistrationReview, candidateId: string | undefined, revision: string) {
  if (revision !== review.revision) throw new Error('stale-review');
  if (!candidateId || !review.candidates.some((candidate) => candidate.id === candidateId)) throw new Error('invalid-candidate');
  return {candidate_id: candidateId, revision};
}

export class RegistrationChoiceError extends Error {
  constructor(message: string, readonly stale: boolean) { super(message); }
}

export async function submitRegistrationChoice(projectId: string, review: RegistrationReview, candidateId: string | undefined, revision: string): Promise<Project> {
  const body = registrationChoice(review, candidateId, revision);
  const response = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/registration-choice`), {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new RegistrationChoiceError(typeof payload.detail === 'string' ? payload.detail : `Request failed (${response.status})`, response.status === 409);
  if (payload.id !== projectId || payload.report?.spatial_mapping?.registration_review?.selected_id !== candidateId) {
    throw new RegistrationChoiceError('unconfirmed-choice', true);
  }
  return payload as Project;
}

export function registrationPreviewPath(projectId: string, preview: string): string {
  const artifact = preview.replace(/^validation\//, '').split('/').map(encodeURIComponent).join('/');
  return apiUrl(`/projects/${encodeURIComponent(projectId)}/validation/${artifact}`);
}

export function registrationReviewSessionKey(projectId: string, revision: string): string {
  return `registration-review:${encodeURIComponent(projectId)}:${encodeURIComponent(revision)}`;
}
