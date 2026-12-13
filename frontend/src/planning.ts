import {errorText} from './api';
import type {PlanPair, PlanPoint} from './types';

export const PLAN_CHUNK_BYTES = 16 * 1024 * 1024;
export const PLAN_TEMPLATE_MAX_BYTES = 8 * 1024 * 1024;
export const PLAN_MAX_PAIRS = 512;
export const PLAN_MAX_TARGETS = 10000;

export type PlanInputRole = 'pre' | 'board' | 'mis';

export function parseTargets(input: string, [width, height]: PlanPoint, existingCount = 0): PlanPoint[] {
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new Error('points');
  }
  if (existingCount + lines.length > PLAN_MAX_TARGETS) {
    throw new Error('limit');
  }
  return lines.map((line): PlanPoint => {
    const fields = line.split(/\s*[,，]\s*|\s+/);
    if (fields.length !== 2 || fields.some((field) => field.length === 0)) {
      throw new Error('points');
    }
    const x = Number(fields[0]);
    const y = Number(fields[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= width || y < 0 || y >= height) {
      throw new Error('points');
    }
    return [x, y];
  });
}

export function validatePlanFile(role: PlanInputRole, file: Pick<File, 'name' | 'size'>): string | null {
  if (!file.size || file.size <= 0) return 'files';
  const lower = file.name.toLowerCase();
  if (role === 'mis') {
    if (!lower.endsWith('.mis') && !lower.endsWith('.bak')) return 'files';
    if (file.size > PLAN_TEMPLATE_MAX_BYTES) return 'size';
    return null;
  }
  if (!lower.endsWith('.png') && !lower.endsWith('.tif') && !lower.endsWith('.tiff')) {
    return 'files';
  }
  return null;
}

export function formatPlanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatPoint(point?: PlanPoint | null, digits = 2): string {
  return point ? point.map((v) => v.toFixed(digits)).join(', ') : '—';
}

export function isBoardFilenameMismatch(imageFile: string, boardFilename: string): boolean {
  const expected = imageFile.split(/[\\/]/).pop()?.trim().toLowerCase() ?? '';
  const actual = boardFilename.trim().toLowerCase();
  return Boolean(expected && actual && expected !== actual);
}

export function sanitizeAreaPrefix(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
}

export function buildPlanExportFilename(misName: string, id: string, kind: 'mis' | 'csv' | 'py'): string {
  const stem = misName.replace(/\.[^.]+$/, '') || 'plan';
  return `${stem}-${id.slice(0, 8)}-${kind === 'mis' ? 'draft' : kind === 'py' ? 'generate' : 'targets'}.${kind}`;
}

export function findNearestPointIndex(points: PlanPoint[], cursor: PlanPoint, maxDistance: number, include?: (i: number) => boolean): number {
  let bestIndex = -1;
  let bestDistance = maxDistance;
  for (let i = 0; i < points.length; i += 1) {
    if (include && !include(i)) continue;
    const d = Math.hypot(points[i][0] - cursor[0], points[i][1] - cursor[1]);
    if (d <= bestDistance) {
      bestDistance = d;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export type AffineResidualResult =
  | {valid: true; residuals: number[]; rmsPx: number; maxPx: number}
  | {valid: false; reason: 'few' | 'degenerate'};

function solveLinear3(a: number[][], b: number[]): number[] | null {
  const m = a.map((row, idx) => [...row, b[idx]]);
  for (let col = 0; col < 3; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < 3; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-10) return null;
    if (pivot !== col) [m[col], m[pivot]] = [m[pivot], m[col]];
    const diag = m[col][col];
    for (let j = col; j < 4; j += 1) m[col][j] /= diag;
    for (let row = 0; row < 3; row += 1) {
      if (row === col) continue;
      const factor = m[row][col];
      for (let j = col; j < 4; j += 1) m[row][j] -= factor * m[col][j];
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

/** Fit a 2D affine model in centered coordinates and return per-pair reprojection errors in board pixels. */
export function computeAffineResiduals(pairs: PlanPair[]): AffineResidualResult {
  if (pairs.length < 3) return {valid: false, reason: 'few'};
  let mx = 0;
  let my = 0;
  for (const [[px, py]] of pairs) {
    mx += px;
    my += py;
  }
  mx /= pairs.length;
  my /= pairs.length;

  const xtx = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const xtbx = [0, 0, 0];
  const xtby = [0, 0, 0];

  for (const [[px, py], [bx, by]] of pairs) {
    const row = [px - mx, py - my, 1];
    for (let i = 0; i < 3; i += 1) {
      xtbx[i] += row[i] * bx;
      xtby[i] += row[i] * by;
      for (let j = 0; j < 3; j += 1) {
        xtx[i][j] += row[i] * row[j];
      }
    }
  }

  const cx = solveLinear3(xtx, xtbx);
  const cy = solveLinear3(xtx, xtby);
  if (!cx || !cy) return {valid: false, reason: 'degenerate'};

  const det = cx[0] * cy[1] - cx[1] * cy[0];
  const norm = Math.hypot(cx[0], cx[1], cy[0], cy[1]);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10 * Math.max(1, norm * norm)) {
    return {valid: false, reason: 'degenerate'};
  }

  const residuals: number[] = [];
  let sumSq = 0;
  let maxPx = 0;
  for (const [[px, py], [bx, by]] of pairs) {
    const dx = px - mx;
    const dy = py - my;
    const predX = cx[0] * dx + cx[1] * dy + cx[2];
    const predY = cy[0] * dx + cy[1] * dy + cy[2];
    const err = Math.hypot(predX - bx, predY - by);
    residuals.push(err);
    sumSq += err * err;
    if (err > maxPx) maxPx = err;
  }

  return {
    valid: true,
    residuals,
    rmsPx: Math.sqrt(sumSq / pairs.length),
    maxPx,
  };
}

const messages: Record<string, [string, string]> = {
  files: ['请选择有效的 PNG / TIFF 图像和 .mis 标定模板。', 'Select valid PNG / TIFF images and a .mis calibration template.'],
  image: ['图像解码失败，请检查图像格式。', 'Image decoding failed. Check the image format.'],
  template: ['模板需要 ImageFile 和至少三个有效、非共线的 TeachPoint。', 'Template needs ImageFile and at least three valid non-collinear TeachPoints.'],
  size: ['模板文件上限为 8 MiB。', 'Template size limit is 8 MiB.'],
  chunk: ['上传中断或校验失败，请重新导入。', 'Upload interrupted or checksum failed. Import again.'],
  bounds: ['标定点或选点超出图像范围，请核对工作板图。', 'Landmarks or targets are outside image bounds. Check the working plate image.'],
  missing: ['找不到该任务，请重新导入。', 'Plan not found. Import again.'],
  unattached: ['请先补入同一块板的标定模板。', 'Attach the calibration template for this plate first.'],
  attached: ['已关联模板。请保存编辑并重新打开任务。', 'A template is already attached. Save and reopen the task.'],
  busy: ['当前任务正在处理中，请稍候再试。', 'This plan is currently processing. Please try again shortly.'],
  ambiguous: ['无法唯一匹配两端的圆环纹理，请在板图上指定两个对应标记。', 'No unique ring texture match at both ends. Select the two matching plate markers.'],
  markers: ['自动匹配失败。请调整板图范围或手动配对。', 'Automatic matching failed. Adjust the plate view or pair landmarks manually.'],
  degenerate: ['请在两幅图中选择至少三组不共线的对应点。', 'Choose at least three non-collinear landmark pairs.'],
  regions: ['请检查区域边长、采集方法和步长设置。', 'Check area size, acquisition method, and raster settings.'],
  confirm: ['请先核对坐标系与单位并勾选确认，同时确保所有目标在板图范围内。', 'Verify alignment and units, check the confirmation box, and ensure all targets are inside the plate.'],
  collision: ['区域名称与模板已有区域重复，请更换前缀。', 'Area name collides with an existing area in the template. Change the prefix.'],
  points: ['每行请输入一对图内坐标 x,y（支持逗号、空格或制表符分隔）。', 'Enter one in-bounds x,y coordinate pair per line (comma, space, or tab separated).'],
  limit: ['最多支持 512 对配准标记和 10,000 个目标。', 'Limit of 512 landmark pairs and 10,000 targets exceeded.'],
};

export function planError(error: unknown, language: 'zh' | 'en'): string {
  const text = errorText(error, language);
  return messages[text]?.[language === 'zh' ? 0 : 1] ?? text;
}
