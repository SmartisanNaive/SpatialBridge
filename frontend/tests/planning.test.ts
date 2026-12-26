import assert from 'node:assert/strict';
import test from 'node:test';
import {editPlan, newTargets, type TargetHistory} from '../src/targetEditing.ts';
import {
  PLAN_MAX_TARGETS,
  PLAN_TEMPLATE_MAX_BYTES,
  buildPlanExportFilename,
  samplingSummary,
  gridAreaSize,
  resolveExportReviewIndex,
  validPositiveRange,
  computeAffineResiduals,
  findNearestPointIndex,
  fitAffineMatrix,
  isBoardFilenameMismatch,
  parseTargets,
  planError,
  sanitizeAreaPrefix,
  validatePlanFile,
} from '../src/planning.ts';

test('parseTargets accepts comma, Chinese comma, space, and tab separators and ignores blank lines', () => {
  const parsed = parseTargets('\n 10, 20 \n30，40\n50.5\t60.25\n\n70 80\n', [100, 100]);
  assert.deepEqual(parsed, [
    [10, 20],
    [30, 40],
    [50.5, 60.25],
    [70, 80],
  ]);
});

test('parseTargets rejects empty input, out-of-bounds points, and exceeding target limit', () => {
  assert.throws(() => parseTargets('   \n  ', [100, 100]), /points/);
  assert.throws(() => parseTargets('100, 50', [100, 100]), /points/);
  assert.throws(() => parseTargets('-1, 50', [100, 100]), /points/);
  assert.throws(() => parseTargets('10, 20, 30', [100, 100]), /points/);
  assert.throws(() => parseTargets('10, 20', [100, 100], PLAN_MAX_TARGETS), /limit/);
});

test('validatePlanFile enforces extensions, non-empty files, and 8 MiB template limit', () => {
  assert.equal(validatePlanFile('pre', {name: 'sample.tif', size: 1024}), null);
  assert.equal(validatePlanFile('board', {name: 'plate.PNG', size: 1024}), null);
  assert.equal(validatePlanFile('pre', {name: 'sample.jpg', size: 1024}), 'files');
  assert.equal(validatePlanFile('pre', {name: 'sample.png', size: 0}), 'files');
  assert.equal(validatePlanFile('mis', {name: 'calib.bak', size: PLAN_TEMPLATE_MAX_BYTES}), null);
  assert.equal(validatePlanFile('mis', {name: 'calib.mis', size: PLAN_TEMPLATE_MAX_BYTES + 1}), 'size');
  assert.equal(validatePlanFile('mis', {name: 'calib.xml', size: 1024}), 'files');
});

test('computeAffineResiduals computes exact zero residuals for affine pairs and flags collinear pairs', () => {
  const few = computeAffineResiduals([
    [[0, 0], [10, 20]],
    [[10, 0], [30, 20]],
  ]);
  assert.deepEqual(few, {valid: false, reason: 'few'});

  const collinear = computeAffineResiduals([
    [[0, 0], [0, 0]],
    [[10, 10], [20, 20]],
    [[20, 20], [40, 40]],
  ]);
  assert.deepEqual(collinear, {valid: false, reason: 'degenerate'});

  // Exact affine map: bx = 2 * px + 1000, by = -3 * py + 2000
  const exact = computeAffineResiduals([
    [[10000, 10000], [21000, -28000]],
    [[10100, 10000], [21200, -28000]],
    [[10000, 10200], [21000, -28600]],
    [[10050, 10100], [21100, -28300]],
  ]);
  assert.equal(exact.valid, true);
  if (exact.valid) {
    assert.ok(exact.rmsPx < 1e-6);
    assert.ok(exact.maxPx < 1e-6);
  }
  const mat = fitAffineMatrix([
    [[10000, 10000], [21000, -28000]],
    [[10100, 10000], [21200, -28000]],
    [[10000, 10200], [21000, -28600]],
    [[10050, 10100], [21100, -28300]],
  ]);
  assert.ok(mat !== null);
  assert.ok(Math.abs(mat.a - 2) < 1e-9);
  assert.ok(Math.abs(mat.b) < 1e-9);
  assert.ok(Math.abs(mat.c) < 1e-9);
  assert.ok(Math.abs(mat.d + 3) < 1e-9);
  assert.ok(Math.abs(mat.tx - 1000) < 1e-6);
  assert.ok(Math.abs(mat.ty - 2000) < 1e-6);
});

test('findNearestPointIndex, filename mismatch, prefix sanitization, and export naming work reliably', () => {
  const idx = findNearestPointIndex(
    [
      [10, 10],
      [50, 50],
      [54, 52],
    ],
    [53, 51],
    10,
  );
  assert.equal(idx, 2);
  assert.equal(findNearestPointIndex([[10, 10]], [100, 100], 10), -1);

  assert.equal(isBoardFilenameMismatch('C:\\Data\\Plate_01.tif', 'plate_01.tif'), false);
  assert.equal(isBoardFilenameMismatch('C:\\Data\\Plate_01.tif', 'other.png'), true);
  assert.equal(isBoardFilenameMismatch('../plates/plate.tif', 'plate_multires.tiff'), true);
  assert.equal(isBoardFilenameMismatch('../plates/plate.tif', 'plate.tif'), false);
  assert.equal(buildPlanExportFilename('test.bak', 'abcdef123', 'py'), 'test-abcdef12-generate.py');
  assert.equal(sanitizeAreaPrefix('SB 01/test*!'), 'SB01test');
  assert.equal(buildPlanExportFilename('sample.mis', '1234567890abcdef', 'csv'), 'sample-12345678-targets.csv');
  assert.equal(buildPlanExportFilename('sample.bak', '1234567890abcdef', 'mis'), 'sample-12345678-draft.mis');
});

test('planError localizes known backend codes in both Chinese and English', () => {
  assert.ok(planError(new Error('confirm'), 'en').includes('Verify alignment'));
  assert.ok(planError(new Error('confirm'), 'zh').includes('核对'));
  assert.ok(planError(new Error('markers'), 'en').includes('Automatic matching failed'));
});


test('undo restores targets without reusing IDs or losing calibration changes', () => {
  const state: TargetHistory = {past: [], future: [], plan: {
    targets: [], nextId: 1, pairs: [], raster: null, prefix: 'SB', confirmed: true,
    strategy: 'single', gridDiameter: 20, gridArea: null, side: null, diameter: null, append: false,
  }};
  const added = editPlan(state, {targets: newTargets([[1, 2], [3, 4]], 1, 'A'), nextId: 3});
  const undo = editPlan(editPlan(added, {pairs: []}), 'undo');
  assert.equal(undo.plan.confirmed, false);
  assert.equal(undo.plan.targets.length, 0);
  assert.equal(undo.plan.nextId, 3);
  assert.deepEqual(editPlan(undo, 'redo').plan.targets, added.plan.targets);
  const replaced = editPlan(undo, {targets: newTargets([[5, 6]], undo.plan.nextId, 'B'), nextId: 4});
  assert.equal(editPlan(replaced, 'redo').plan.targets[0].id, 3);
  assert.equal(findNearestPointIndex([[1, 2], [1, 2]], [1, 2], 10, (i) => i === 0), 0);
});


test('grid summaries track enabled targets and preserve a separate spot CSV', () => {
  assert.deepEqual(gridAreaSize(20, null), [60, 60]);
  assert.deepEqual(gridAreaSize(10, null), [30, 30]);
  assert.deepEqual(gridAreaSize(10, [24, 32]), [24, 32]);
  assert.equal(samplingSummary('single', 20, 2), null);
  assert.deepEqual(samplingSummary('standard', 20, 2), {step: 20, span: 60, total: 18});
  assert.deepEqual(samplingSummary('overlap', 20, 1), {step: 10, span: 40, total: 9});
  assert.deepEqual(samplingSummary('overlap', 15, 0), {step: 7.5, span: 30, total: 0});
  assert.equal(buildPlanExportFilename('plate.mis', '123456789', 'samples'), 'plate-12345678-sampling_points.csv');
  assert.equal(resolveExportReviewIndex([{enabled: false}, {enabled: true}], -1), 1);
  assert.equal(resolveExportReviewIndex([{enabled: false}, {enabled: true}], 0), 1);
  assert.equal(resolveExportReviewIndex([{enabled: true}, {enabled: true}], 1), 1);
  assert.equal(resolveExportReviewIndex([{enabled: false}], 0), -1);
  assert.equal(validPositiveRange(null, 0.01, 100000), false);
  assert.equal(validPositiveRange(0, 0.01, 100000), false);
  assert.equal(validPositiveRange(0.01, 0.01, 100000), true);
  assert.equal(validPositiveRange(12.5, 0.01, 100000), true);
});
