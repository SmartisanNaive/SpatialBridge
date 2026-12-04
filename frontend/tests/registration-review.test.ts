import assert from 'node:assert/strict';
import test from 'node:test';
import {needsRegistrationReview, registrationChoice, registrationPreviewPath, registrationReviewSessionKey, RegistrationChoiceError, submitRegistrationChoice} from '../src/registrationReview.ts';
import type {RegistrationReview} from '../src/types.ts';

const review: RegistrationReview = {
  revision: 'revision-2', candidates: [
    {id: 'flip-x', signs: [-1, 1], offset: [2, -3], overlap_fraction: .94, preview: 'validation/candidates/flip x.jpg'},
    {id: 'flip-y', signs: [1, -1], offset: [-4, 5], overlap_fraction: .93, preview: 'validation/candidates/flip-y.jpg'},
  ], direction_resolved: true, integer_offset_resolved: false, geometry_passed: true, truncated: false,
};

test('review is prompted only for unresolved registration without a user choice', () => {
  assert.equal(needsRegistrationReview(), false);
  assert.equal(needsRegistrationReview(review), true);
  assert.equal(needsRegistrationReview({...review, integer_offset_resolved: true}), false);
  assert.equal(needsRegistrationReview({...review, direction_resolved: false, integer_offset_resolved: true}), true);
  assert.equal(needsRegistrationReview({...review, selected_id: 'flip-y'}), false);
  assert.equal(needsRegistrationReview({...review, integer_offset_resolved: true, geometry_passed: false}), false);
});

test('choice requires an explicit current candidate and revision', () => {
  assert.throws(() => registrationChoice(review, undefined, review.revision), /invalid-candidate/);
  assert.throws(() => registrationChoice(review, 'invented', review.revision), /invalid-candidate/);
  assert.throws(() => registrationChoice(review, 'flip-y', 'revision-1'), /stale-review/);
  assert.deepEqual(registrationChoice(review, 'flip-y', review.revision), {candidate_id: 'flip-y', revision: 'revision-2'});
  assert.throws(() => registrationChoice({...review, candidates: []}, 'flip-y', review.revision), /invalid-candidate/);
});

test('preview and session keys preserve project and revision identity', () => {
  assert.equal(registrationPreviewPath('a/b', review.candidates[0].preview), '/api/projects/a%2Fb/validation/candidates/flip%20x.jpg');
  assert.notEqual(registrationReviewSessionKey('a', 'r1'), registrationReviewSessionKey('a', 'r2'));
  assert.notEqual(registrationReviewSessionKey('a', 'r1'), registrationReviewSessionKey('b', 'r1'));
});

test('submission sends candidate and revision and accepts only confirmed project results', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input, init) => {
      assert.equal(input, '/api/projects/project/registration-choice');
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(init!.body as string), {candidate_id: 'flip-y', revision: review.revision});
      return Response.json({id: 'project', status: 'ready', report: {spatial_mapping: {registration_review: {...review, selected_id: 'flip-y'}}}});
    }) as typeof fetch;
    assert.equal((await submitRegistrationChoice('project', review, 'flip-y', review.revision)).id, 'project');
    globalThis.fetch = (async () => Response.json({detail: 'expired'}, {status: 409})) as typeof fetch;
    await assert.rejects(submitRegistrationChoice('project', review, 'flip-y', review.revision), (error: unknown) => error instanceof RegistrationChoiceError && error.stale);
    globalThis.fetch = (async () => Response.json({detail: 'failed'}, {status: 500})) as typeof fetch;
    await assert.rejects(submitRegistrationChoice('project', review, 'flip-y', review.revision), (error: unknown) => error instanceof RegistrationChoiceError && !error.stale && error.message === 'failed');
    globalThis.fetch = (async () => Response.json({id: 'project', status: 'ready'})) as typeof fetch;
    await assert.rejects(submitRegistrationChoice('project', review, 'flip-y', review.revision), (error: unknown) => error instanceof RegistrationChoiceError && error.stale);
  } finally { globalThis.fetch = originalFetch; }
});
