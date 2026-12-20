/* Pure layout and spring motion maths for FrostedFolderLookbook: no DOM or React.
   The scene is a flat lay seen from above: things slide on the table, swing on the
   spine and settle on critically/lightly damped springs. */

export const FOLDER_ASPECT = 0.75;
export const FOLDER_SPINE = 0.07;
export const FOLDER_HINT_H = 30;
export const FOLDER_PRINT_RATIO = 1.42;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Blank pages resting inside the folder back cover (centre offset, size fraction, angle deg). */
export const FOLDER_PAPER = [
  {dx: 0.05, dy: -0.04, w: 0.9, h: 0.955, r: -1.6},
  {dx: 0.062, dy: 0.004, w: 0.94, h: 0.93, r: 1.1},
  {dx: 0.055, dy: 0.036, w: 0.86, h: 0.96, r: -0.5},
] as const;

/** Sheet stack offsets inside the closed folder. */
export const FOLDER_STACK = [
  {dx: -0.02, r: -2.2},
  {dx: 0.025, r: 1.4},
  {dx: -0.01, r: -0.8},
  {dx: 0.015, r: 0.6},
] as const;

const SPREAD_R_TWO = [-1.8, 1.8];
const SPREAD_R_MULTI = [-3, 1.6, -1.4, 2.8];

export interface FolderCardLayout {
  x: number;
  y: number;
  r: number;
}

export interface FolderLayout {
  W: number;
  H: number;
  compact: boolean;
  g: number;
  vp: number;
  topInset: number;
  cy: number;
  fw: number;
  fh: number;
  closed: {x: number; y: number};
  pw: number;
  ph: number;
  gap: number;
  cards: FolderCardLayout[];
  n: number;
  bcW: number;
  jaw: {x: number; y: number};
  rest: {x: number; y: number; r: number};
  via: {x: number; y: number};
}

export interface FolderMotion {
  cover: number;
  vc: number;
  clip: number;
  vk: number;
  prints: number[];
  vp: number[];
}

export interface FolderPose {
  bx: number;
  by: number;
  angle: number;
  front: boolean;
  flash: number;
  clip: {x: number; y: number; r: number};
  prints: Array<{x: number; y: number; r: number; p: number}>;
}

export function layoutFor(W: number, H: number, n: number, topBarHeight = 58, showHint = true): FolderLayout {
  const safeN = Math.max(0, n);
  const compact = W < 700;
  const g = compact ? 16 : W < 1100 ? 40 : 56;
  const vp = compact ? 18 : 26;
  const topInset = topBarHeight + (compact ? 8 : 16);
  const hintReserve = showHint ? FOLDER_HINT_H : 0;
  // Centre the folder between the bottom of the top header and the bottom edge / hint button.
  const hintTop = H - vp - hintReserve;
  const areaH = Math.max(160, hintTop - topInset);
  const cy = topInset + areaH / 2;

  // On desktop, fit the open spread (cover + back + set-aside binder clip) cleanly inside the stage.
  const fh = Math.max(
    180,
    Math.round(
      compact
        ? Math.min(areaH / 1.12, (W - g * 2) / 1.08 / FOLDER_ASPECT)
        : Math.min(areaH / 1.16, H * 0.68, (W / 2 - g) / 1.25 / FOLDER_ASPECT),
    ),
  );
  const fw = Math.round(fh * FOLDER_ASPECT);
  const closed = {x: W / 2 - fw / 2, y: cy - fh / 2};

  // Sheets keep one size inside the folder and spread out over the open cover & back.
  const cols = compact ? Math.min(2, Math.max(1, safeN)) : Math.max(1, safeN);
  const rows = Math.max(1, Math.ceil(Math.max(1, safeN) / cols));
  const spreadAngles = safeN <= 2 ? SPREAD_R_TWO : SPREAD_R_MULTI;
  const gap = safeN <= 2
    ? Math.max(compact ? 12 : 24, Math.round(fw * (compact ? 0.045 : 0.09)))
    : Math.max(12, Math.round(fw * 0.06));
  const maxTurnDeg = safeN <= 2 ? (compact ? 1.1 : 1.8) : compact ? 1.5 : 3;
  const turn = Math.sin((maxTurnDeg * Math.PI) / 180) * (FOLDER_PRINT_RATIO / 2);

  // Give 2-sheet spreads generous book-page proportions while still fitting inside the closed folder.
  const maxWidthByFolder = safeN <= 2 ? fw * (compact ? 0.84 : 0.83) : fw * 0.66;
  const maxWidthByHeight = ((fh * (compact ? 0.96 : 0.9)) - gap * (rows - 1)) / rows / FOLDER_PRINT_RATIO;
  const maxWidthByViewport = (W - g * 2 - gap * (cols - 1)) / (cols + turn * 2);
  const pw = Math.max(110, Math.floor(Math.min(maxWidthByViewport, maxWidthByFolder, maxWidthByHeight)));
  const ph = Math.round(pw * FOLDER_PRINT_RATIO);

  const cards: FolderCardLayout[] = [];
  for (let i = 0; i < safeN; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const inRow = Math.min(cols, safeN - r * cols);
    const baseAngle = spreadAngles[i % spreadAngles.length];
    cards.push({
      x: W / 2 + (c - (inRow - 1) / 2) * (pw + gap),
      y: cy + (r - (rows - 1) / 2) * (ph + gap),
      r: compact ? baseAngle * 0.55 : baseAngle,
    });
  }

  // Binder clip: jaw seated on the closed folder edge, and its resting spot on the table once pulled off.
  const bcW = fw * (compact ? 0.24 : 0.27);
  const jaw = {x: closed.x + fw - (bcW * 8) / 120, y: closed.y + fh * 0.415};
  const rest = compact
    ? {x: W / 2 + fw * 0.28, y: Math.min(hintTop - bcW * 0.34, closed.y + fh + (hintTop - closed.y - fh) * 0.55), r: -16}
    : {x: jaw.x + fw * 0.43 + bcW * 0.92, y: closed.y + fh * 0.95, r: 18};
  const via = compact
    ? {x: jaw.x + bcW * 0.55, y: jaw.y + (rest.y - jaw.y) * 0.35}
    : {x: jaw.x + (rest.x - jaw.x) * 0.85, y: jaw.y};

  return {W, H, compact, g, vp, topInset, cy, fw, fh, closed, pw, ph, gap, cards, n: safeN, bcW, jaw, rest, via};
}

export function restState(n: number, open: boolean): FolderMotion {
  const v = open ? 1 : 0;
  return {
    cover: v,
    vc: 0,
    clip: v,
    vk: 0,
    prints: Array.from({length: n}, () => v),
    vp: Array.from({length: n}, () => 0),
  };
}

/** Advance springs by `ms`. Returns true once every body is at rest. */
export function stepMotion(S: FolderMotion, open: boolean, ms: number): boolean {
  const n = S.prints.length;
  let left = Math.min(Math.max(0, ms), 100) / 1000;
  while (left > 1e-6) {
    const dt = Math.min(left, 0.008);
    left -= dt;

    // Clip: critically damped slide off/onto the edge.
    const clipTo = open || S.cover > 0.02 ? 1 : 0;
    S.vk += ((clipTo - S.clip) * 110 - S.vk * 19) * dt;
    S.clip += S.vk * dt;

    // Cover: swings past the table plane slightly so it lands with subtle bounce.
    let home = true;
    for (let i = 0; i < n; i++) {
      if (S.prints[i] > 0.06) home = false;
    }
    const coverTo = open ? (S.clip > 0.4 || S.cover > 0.001 ? 1.07 : -0.07) : home ? -0.07 : 1.07;
    S.vc += ((coverTo - S.cover) * 22 - S.vc * 5.4) * dt;
    S.cover += S.vc * dt;
    if (S.cover > 1) {
      S.cover = 1;
      S.vc = S.vc > 0.3 ? -S.vc * 0.3 : 0;
    } else if (S.cover < 0) {
      S.cover = 0;
      S.vc = S.vc < -0.3 ? -S.vc * 0.24 : 0;
    }

    // Prints: wait for neighbour to move, then slide out on a slightly springy pull.
    for (let i = 0; i < n; i++) {
      const p = S.prints[i];
      const to = open
        ? (S.cover > 0.56 && (i === n - 1 || S.prints[i + 1] > 0.2)) || p > 0.02
          ? 1
          : 0
        : i === 0 || S.prints[i - 1] < 0.8 || p < 0.98
          ? 0
          : 1;
      S.vp[i] += ((to - p) * 90 - S.vp[i] * 15.5) * dt;
      S.prints[i] = p + S.vp[i] * dt;
    }
  }

  const goal = open ? 1 : 0;
  let still =
    Math.abs(S.clip - goal) < 0.002 &&
    Math.abs(S.vk) < 0.02 &&
    S.cover === goal &&
    S.vc === 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(S.prints[i] - goal) > 0.002 || Math.abs(S.vp[i]) > 0.02) still = false;
  }
  if (still) {
    S.clip = goal;
    S.vk = 0;
    for (let i = 0; i < n; i++) {
      S.prints[i] = goal;
      S.vp[i] = 0;
    }
  }
  return still;
}

/** Convert current spring state and hover lift (0..1) into render coordinates. */
export function poseFolder(L: FolderLayout, S: FolderMotion, lift: number): FolderPose {
  const angle = clamp01(S.cover) * 180;
  const cos = Math.cos((angle * Math.PI) / 180);
  // Keep the whole spread centred on desktop; on narrow screens keep the back cover anchored.
  const leftEdge = L.compact ? 0 : Math.min(0, FOLDER_SPINE * L.fw + (1 - FOLDER_SPINE) * L.fw * cos);
  const bx = L.W / 2 - (leftEdge + L.fw) / 2;
  const by = L.closed.y;

  const prints = [];
  for (let i = 0; i < L.n; i++) {
    const k = FOLDER_STACK[i % FOLDER_STACK.length];
    const p = S.prints[i];
    const pc = clamp01(p);
    const hx = bx + L.fw * (0.535 + k.dx);
    const baseOffset = L.n <= 2 ? 0.055 : 0.04;
    const hy =
      by +
      L.fh * (baseOffset + i * 0.012) +
      L.ph / 2 -
      lift * (1 - clamp01(S.cover * 6)) * (0.055 + 0.012 * i) * L.fh;
    const c = L.cards[i];
    const swing = Math.max(-5, Math.min(5, S.vp[i] * 1.5)) * (c.x < hx ? 1 : -1);
    prints.push({
      x: hx + (c.x - hx) * p,
      y: hy + (c.y - hy) * p,
      r: k.r + (c.r - k.r) * p + swing * Math.sin(pc * Math.PI),
      p,
    });
  }

  const u = Math.max(0, Math.min(1.02, S.clip));
  const jx = (1 - u) * (1 - u) * L.jaw.x + 2 * (1 - u) * u * L.via.x + u * u * L.rest.x;
  const jy = (1 - u) * (1 - u) * L.jaw.y + 2 * (1 - u) * u * L.via.y + u * u * L.rest.y;

  return {
    bx,
    by,
    angle,
    front: angle < 90,
    flash: Math.sin((angle * Math.PI) / 180) * 0.2,
    clip: {x: jx, y: jy, r: L.rest.r * u},
    prints,
  };
}
