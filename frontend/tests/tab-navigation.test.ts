import assert from 'node:assert/strict';
import test from 'node:test';
import {nextTabIndex} from '../src/tabNavigation.ts';

test('tab navigation supports arrows, wrapping, Home and End', () => {
  assert.equal(nextTabIndex(1, 'ArrowRight', 3), 2);
  assert.equal(nextTabIndex(2, 'ArrowRight', 3), 0);
  assert.equal(nextTabIndex(0, 'ArrowLeft', 3), 2);
  assert.equal(nextTabIndex(0, 'ArrowDown', 3), 1);
  assert.equal(nextTabIndex(1, 'ArrowUp', 3), 0);
  assert.equal(nextTabIndex(1, 'Home', 3), 0);
  assert.equal(nextTabIndex(1, 'End', 3), 2);
});

test('tab navigation ignores other keys and empty tab lists', () => {
  assert.equal(nextTabIndex(1, 'Enter', 3), undefined);
  assert.equal(nextTabIndex(0, 'ArrowRight', 0), undefined);
  assert.equal(nextTabIndex(-1, 'ArrowRight', 3), 1);
});
