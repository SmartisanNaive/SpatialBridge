import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FOLDER_ASPECT,
  FOLDER_PRINT_RATIO,
  layoutFor,
  poseFolder,
  restState,
  stepMotion,
} from '../src/frostedFolder.ts';

test('layoutFor centres two workspace sheets inside desktop viewport without overlap', () => {
  const layout = layoutFor(1440, 900, 2);
  assert.equal(layout.compact, false);
  assert.equal(layout.cards.length, 2);
  assert.ok(layout.fw > 0 && layout.fh > 0);
  assert.ok(Math.abs(layout.fw / layout.fh - FOLDER_ASPECT) < 0.02);
  assert.ok(layout.pw <= layout.fw * 0.85, 'closed sheet fits inside folder width');
  assert.ok(layout.ph <= layout.fh * 0.92, 'closed sheet fits inside folder height');
  assert.ok(Math.abs(layout.ph / layout.pw - FOLDER_PRINT_RATIO) < 0.02);

  // Two open cards stay separated and symmetrically placed around viewport centre.
  const [left, right] = layout.cards;
  assert.ok(right.x - left.x >= layout.pw + layout.gap - 1);
  assert.ok(Math.abs((left.x + right.x) / 2 - 720) < 1);
  assert.ok(left.x - layout.pw / 2 > 0);
  assert.ok(right.x + layout.pw / 2 < 1440);
  // Keep vertical clearance below header and above bottom hint.
  assert.ok(layout.closed.y >= layout.topInset);
  assert.ok(layout.closed.y + layout.fh < 900 - layout.vp - 20);
});

test('layoutFor keeps compact mobile cards inside bounds', () => {
  const layout = layoutFor(390, 844, 2);
  assert.equal(layout.compact, true);
  assert.equal(layout.cards.length, 2);
  for (const card of layout.cards) {
    assert.ok(card.x - layout.pw / 2 >= 0);
    assert.ok(card.x + layout.pw / 2 <= 390);
    assert.ok(card.y - layout.ph / 2 >= layout.topInset - 10);
    assert.ok(card.y + layout.ph / 2 <= 844);
  }
});

test('stepMotion opens clip, cover, and sheets in physical order and settles cleanly', () => {
  const state = restState(2, false);
  let sawClipLeadCover = false;
  let sawCoverLeadPrints = false;
  let settled = false;

  for (let i = 0; i < 400; i++) {
    settled = stepMotion(state, true, 16);
    if (state.clip > 0.3 && state.cover < 0.1) sawClipLeadCover = true;
    if (state.cover > 0.5 && state.prints[0] < 0.1) sawCoverLeadPrints = true;
    if (settled) break;
  }

  assert.equal(settled, true);
  assert.equal(sawClipLeadCover, true);
  assert.equal(sawCoverLeadPrints, true);
  assert.equal(state.clip, 1);
  assert.equal(state.cover, 1);
  assert.deepEqual(state.prints, [1, 1]);

  // Closing returns everything to 0 and settles.
  for (let i = 0; i < 400; i++) {
    settled = stepMotion(state, false, 16);
    if (settled) break;
  }
  assert.equal(settled, true);
  assert.equal(state.clip, 0);
  assert.equal(state.cover, 0);
  assert.deepEqual(state.prints, [0, 0]);
});

test('poseFolder flips cover face at 90 degrees and lifts closed sheets on hover', () => {
  const layout = layoutFor(1280, 720, 2);
  const closedIdle = poseFolder(layout, restState(2, false), 0);
  const closedHover = poseFolder(layout, restState(2, false), 1);
  const opened = poseFolder(layout, restState(2, true), 0);

  assert.equal(closedIdle.front, true);
  assert.equal(closedIdle.angle, 0);
  assert.ok(closedHover.prints[0].y < closedIdle.prints[0].y, 'hover lifts prints inside closed folder');
  assert.equal(opened.front, false);
  assert.equal(opened.angle, 180);
  assert.ok(Math.abs(opened.prints[0].x - layout.cards[0].x) < 1);
  assert.ok(Math.abs(opened.prints[1].x - layout.cards[1].x) < 1);
});
