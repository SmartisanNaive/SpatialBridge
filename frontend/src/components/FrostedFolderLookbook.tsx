import * as React from 'react';
import {ArrowRight} from 'lucide-react';
import {TranslatedText} from '../i18n';
import {
  FOLDER_HINT_H,
  FOLDER_PAPER,
  FOLDER_SPINE,
  type FolderLayout,
  layoutFor,
  poseFolder,
  restState,
  stepMotion,
} from '../frostedFolder';
import './FrostedFolderLookbook.css';

export interface FolderSheet {
  /** Portrait illustration/photo, about 3:4. */
  image: string;
  alt?: string;
  /** Short phase/label, e.g. "采集前" or "Before". */
  code?: string;
  title: string;
  detail?: string;
  /** Action label at the bottom of the card. */
  action?: string;
  /** Optional navigation target when the folder is open. */
  href?: string;
  onSelect?: () => void;
}

export interface FrostedFolderLookbookProps {
  title: string;
  subtitle?: string;
  line?: string;
  footer?: string;
  wordmark?: string;
  sheets: FolderSheet[];
  openLabel?: string;
  closeLabel?: string;
  tint?: string;
  paper?: string;
  background?: string;
  surface?: 'dark' | 'light';
  showHint?: boolean;
  topBarHeight?: number;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  height?: string;
  className?: string;
}

export function FrostedFolderLookbook({
  title,
  subtitle,
  line,
  footer,
  wordmark = 'Bridge',
  sheets,
  openLabel = 'Open folder',
  closeLabel = 'Close folder',
  tint = '#52b8a3',
  paper = '#f3f7f6',
  background = '#080d0b',
  surface = 'dark',
  showHint = true,
  topBarHeight = 58,
  defaultOpen = false,
  onOpenChange,
  height = '100dvh',
  className,
}: FrostedFolderLookbookProps) {
  const list = React.useMemo(() => sheets.slice(0, 4), [sheets]);
  const n = list.length;
  const uid = React.useId().replace(/[^a-zA-Z0-9]/g, '');
  const [open, setOpen] = React.useState(defaultOpen);
  const [layout, setLayout] = React.useState<FolderLayout | null>(null);

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const shellRef = React.useRef<HTMLDivElement | null>(null);
  const coverRef = React.useRef<HTMLDivElement | null>(null);
  const faceRef = React.useRef<HTMLDivElement | null>(null);
  const bclipRef = React.useRef<SVGSVGElement | null>(null);
  const sheetRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const gradRef = React.useRef<SVGLinearGradientElement | null>(null);
  const lightRef = React.useRef<SVGFEDistantLightElement | null>(null);
  const glossRef = React.useRef<SVGRectElement | null>(null);

  const motion = React.useRef({
    layout: null as FolderLayout | null,
    state: restState(n, defaultOpen),
    open: defaultOpen,
    raf: 0,
    last: 0,
    reduced: false,
    mx: 0,
    my: 0,
    tx: 0,
    ty: 0,
    vx: 0,
    vy: 0,
    hover: 0,
    lift: 0,
    vl: 0,
  });

  const paint = React.useCallback(() => {
    const s = motion.current;
    const lay = s.layout;
    const shell = shellRef.current;
    const cover = coverRef.current;
    if (!lay || !shell || !cover) return;
    const p = poseFolder(lay, s.state, s.lift);
    const amp = 10 - 7.5 * (p.angle / 180);
    shell.style.transformOrigin = `${(lay.W / 2 - p.bx).toFixed(1)}px ${(lay.cy - p.by).toFixed(1)}px`;
    shell.style.transform =
      `translate3d(${p.bx.toFixed(2)}px,${p.by.toFixed(2)}px,0) rotateX(${(-s.ty * amp).toFixed(3)}deg) rotateY(${(s.tx * amp).toFixed(3)}deg)`;
    shell.style.setProperty('--ffl-lx', `${(50 + s.tx * 40).toFixed(1)}%`);
    shell.style.setProperty('--ffl-ly', `${(38 + s.ty * 34).toFixed(1)}%`);
    shell.style.setProperty('--ffl-fl', p.flash.toFixed(3));
    cover.style.transform = `rotateY(${(-p.angle).toFixed(2)}deg)`;
    if (faceRef.current) faceRef.current.style.opacity = p.front ? '1' : '0';

    for (let i = 0; i < p.prints.length; i++) {
      const el = sheetRefs.current[i];
      if (!el) continue;
      const q = p.prints[i];
      const deep = (1 - Math.max(0, Math.min(1, q.p))) * lay.fw * 0.007 * (1 + i * 0.2);
      el.style.transform =
        `translate3d(${(q.x - lay.pw / 2 - p.bx - s.tx * deep).toFixed(2)}px,${(q.y - lay.ph / 2 - p.by - s.ty * deep).toFixed(2)}px,0) rotate(${q.r.toFixed(3)}deg)`;
      el.style.zIndex = p.front ? '2' : '6';
    }

    const bc = bclipRef.current;
    if (bc) {
      bc.style.transform =
        `translate3d(${(p.clip.x - lay.jaw.x - (p.bx - lay.closed.x)).toFixed(2)}px,${(p.clip.y - lay.jaw.y).toFixed(2)}px,0) rotate(${p.clip.r.toFixed(2)}deg)`;
    }
    if (gradRef.current) {
      gradRef.current.setAttribute('gradientTransform', `rotate(${(18 + s.tx * 50 + s.ty * 24).toFixed(1)} .5 .5)`);
    }
    if (lightRef.current) {
      lightRef.current.setAttribute('azimuth', (235 + s.tx * 70).toFixed(1));
    }
    if (glossRef.current) {
      glossRef.current.setAttribute('x', (86 + s.tx * 9).toFixed(1));
    }
  }, []);

  const kick = React.useCallback(() => {
    const s = motion.current;
    if (s.raf) return;
    s.last = 0;
    const tick = () => {
      const now = performance.now();
      const dt = s.last ? Math.min(100, now - s.last) : 16;
      s.last = now;
      let still = true;
      if (s.reduced) {
        s.state = restState(s.state.prints.length, s.open);
        s.tx = s.ty = s.vx = s.vy = s.lift = s.vl = 0;
      } else {
        still = stepMotion(s.state, s.open, dt);
        let left = dt / 1000;
        while (left > 1e-6) {
          const h = Math.min(left, 0.008);
          left -= h;
          s.vx += ((s.mx - s.tx) * 70 - s.vx * 11.5) * h;
          s.tx += s.vx * h;
          s.vy += ((s.my - s.ty) * 70 - s.vy * 11.5) * h;
          s.ty += s.vy * h;
          s.vl += ((s.hover - s.lift) * 150 - s.vl * 14) * h;
          s.lift += s.vl * h;
        }
        if (Math.abs(s.mx - s.tx) > 0.002 || Math.abs(s.my - s.ty) > 0.002 || Math.abs(s.vx) > 0.01 || Math.abs(s.vy) > 0.01) {
          still = false;
        }
        if (Math.abs(s.hover - s.lift) > 0.003 || Math.abs(s.vl) > 0.01) {
          still = false;
        }
      }
      paint();
      s.raf = still ? 0 : requestAnimationFrame(tick);
    };
    s.raf = requestAnimationFrame(tick);
  }, [paint]);

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.current.reduced = mq.matches;
    const onMq = () => {
      motion.current.reduced = mq.matches;
      kick();
    };
    mq.addEventListener('change', onMq);

    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      if (r.width < 10 || r.height < 10) return;
      const lay = layoutFor(r.width, r.height, n, topBarHeight, showHint);
      motion.current.layout = lay;
      if (motion.current.state.prints.length !== n) {
        motion.current.state = restState(n, motion.current.open);
      }
      setLayout(lay);
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      mq.removeEventListener('change', onMq);
      cancelAnimationFrame(motion.current.raf);
      motion.current.raf = 0;
    };
  }, [n, topBarHeight, showHint, kick]);

  React.useLayoutEffect(() => {
    paint();
  }, [layout, paint]);

  const toggle = React.useCallback(
    (next?: boolean) => {
      const s = motion.current;
      const to = next === undefined ? !s.open : next;
      if (to === s.open) return;
      s.open = to;
      if (to) s.hover = 0;
      setOpen(to);
      onOpenChange?.(to);
      kick();
    },
    [kick, onOpenChange],
  );

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggle(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, toggle]);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = motion.current;
    if (e.pointerType !== 'mouse' || s.reduced) return;
    const r = e.currentTarget.getBoundingClientRect();
    s.mx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    s.my = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    kick();
  };

  const onPointerLeave = () => {
    const s = motion.current;
    s.mx = s.my = 0;
    s.hover = 0;
    kick();
  };

  const onHover = (v: number) => (e: React.PointerEvent) => {
    const s = motion.current;
    if (e.pointerType !== 'mouse' || s.reduced) return;
    s.hover = s.open ? 0 : v;
    kick();
  };

  const fw = layout ? layout.fw : 0;
  const fh = layout ? layout.fh : 0;
  const pw = layout ? layout.pw : 0;
  const vars = {
    '--ffl-bg': background,
    '--ffl-tint': tint,
    '--ffl-paper': paper,
    '--ffl-t': `${(layout ? Math.max(12, Math.min(20, fw * 0.044)) : 14).toFixed(2)}px`,
    '--ffl-s': `${(layout ? Math.max(7.5, Math.min(10.5, fw * 0.022)) : 8.5).toFixed(2)}px`,
    '--ffl-c': `${(layout ? Math.max(10.5, Math.min(13.5, pw * 0.042)) : 12).toFixed(2)}px`,
    '--ffl-m': `${layout ? Math.max(8, Math.round(pw * 0.048)) : 10}px`,
    '--ffl-lx': '50%',
    '--ffl-ly': '38%',
    '--ffl-fl': '0',
  } as React.CSSProperties;

  const pcH = fh * 0.17;
  const bcW = layout ? layout.bcW : 0;

  return (
    <div
      ref={rootRef}
      className={`ffl-root ffl-${surface}${open ? ' ffl-open' : ''}${className ? ` ${className}` : ''}`}
      style={{...vars, height, minHeight: height}}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      <div className="ffl-glow" aria-hidden="true" />
      <div className="ffl-rig" style={{visibility: layout ? 'visible' : 'hidden'}}>
        <div
          ref={shellRef}
          className="ffl-shell"
          style={{width: fw, height: fh}}
          role={showHint ? undefined : 'button'}
          tabIndex={showHint ? undefined : 0}
          aria-expanded={showHint ? undefined : open}
          aria-label={showHint ? undefined : open ? closeLabel : openLabel}
          onClick={() => toggle()}
          onKeyDown={(e) => {
            if (showHint || e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggle();
            }
          }}
          onPointerEnter={onHover(1)}
          onPointerLeave={onHover(0)}
        >
          <div className="ffl-back" aria-hidden="true" />
          {layout && !layout.compact ? <div className="ffl-tab" aria-hidden="true" /> : null}
          {FOLDER_PAPER.map((k, i) => (
            <div
              key={i}
              className={`ffl-paper${i === FOLDER_PAPER.length - 1 ? ' ffl-ruled' : ''}`}
              aria-hidden="true"
              style={{
                left: `${((0.5 + k.dx - k.w / 2) * 100).toFixed(2)}%`,
                top: `${((0.5 + k.dy - k.h / 2) * 100).toFixed(2)}%`,
                width: `${(k.w * 100).toFixed(2)}%`,
                height: `${(k.h * 100).toFixed(2)}%`,
                transform: `rotate(${k.r}deg)`,
              }}
            />
          ))}

          {list.map((sh, i) => {
            const inner = (
              <>
                <div className="ffl-photo">
                  <img
                    src={sh.image}
                    alt={sh.alt || sh.title}
                    decoding="async"
                    draggable={false}
                  />
                </div>
                <div className="ffl-cap">
                  <div className="ffl-cap-top">
                    <span className="ffl-name"><TranslatedText text={sh.title} /></span>
                    {sh.code ? <span className="ffl-code"><TranslatedText text={sh.code} /></span> : null}
                  </div>
                  {sh.detail ? <p className="ffl-det"><TranslatedText text={sh.detail} /></p> : null}
                  {sh.action ? (
                    <div className="ffl-action">
                      <span><TranslatedText text={sh.action} /></span>
                      <ArrowRight size={15} strokeWidth={1.9} aria-hidden="true" />
                    </div>
                  ) : null}
                </div>
              </>
            );

            return (
              <div
                key={sh.href ?? i}
                ref={(el) => {
                  sheetRefs.current[i] = el;
                }}
                className="ffl-sheet"
                style={{width: pw, height: layout ? layout.ph : 0}}
                aria-hidden={!open}
                onClick={(e) => {
                  if (motion.current.open) {
                    e.stopPropagation();
                  }
                }}
              >
                {sh.href ? (
                  <a
                    href={sh.href}
                    className="ffl-in"
                    tabIndex={open ? 0 : -1}
                    aria-label={`${sh.code ? `${sh.code}: ` : ''}${sh.title}`}
                    onClick={(e) => {
                      if (!motion.current.open) {
                        e.preventDefault();
                        toggle(true);
                        return;
                      }
                      sh.onSelect?.();
                    }}
                  >
                    {inner}
                  </a>
                ) : (
                  <div
                    className="ffl-in"
                    role="group"
                    aria-label={`${sh.code ? `${sh.code}: ` : ''}${sh.title}`}
                    onClick={() => {
                      if (motion.current.open) sh.onSelect?.();
                    }}
                  >
                    {inner}
                  </div>
                )}
              </div>
            );
          })}

          <div
            ref={coverRef}
            className="ffl-cover"
            style={{left: `${FOLDER_SPINE * 100}%`, transformOrigin: '0 50%'}}
          >
            <div className="ffl-sheen" aria-hidden="true" />
            <div ref={faceRef} className="ffl-face">
              <div className="ffl-head">
                <h1 className="ffl-title"><TranslatedText text={title} /></h1>
                {subtitle ? <p><TranslatedText text={subtitle} /></p> : null}
                {line ? <p><TranslatedText text={line} /></p> : null}
              </div>
              <div className="ffl-foot">
                {footer ? <p><TranslatedText text={footer} /></p> : <span />}
                {wordmark ? (
                  <svg className="ffl-mark" viewBox="0 0 300 84" role="img" aria-label={wordmark}>
                    <defs>
                      <linearGradient id={`${uid}c`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#ffffff" />
                        <stop offset=".42" stopColor="#a4cbc2" />
                        <stop offset=".56" stopColor="#f2fdf9" />
                        <stop offset="1" stopColor="#77a79c" />
                      </linearGradient>
                      <filter id={`${uid}f`} x="-8%" y="-30%" width="116%" height="160%" colorInterpolationFilters="sRGB">
                        <feTurbulence type="fractalNoise" baseFrequency="0.014 0.026" numOctaves="2" seed="4" result="n" />
                        <feDisplacementMap in="SourceGraphic" in2="n" scale="12" xChannelSelector="R" yChannelSelector="G" result="d" />
                        <feGaussianBlur in="d" stdDeviation="1.1" result="b" />
                        <feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 15 -5.5" result="goo" />
                        <feGaussianBlur in="goo" stdDeviation="1.2" result="h" />
                        <feSpecularLighting in="h" surfaceScale="3.6" specularConstant="1.3" specularExponent="20" lightingColor="#ffffff" result="s">
                          <feDistantLight ref={lightRef} azimuth="235" elevation="44" />
                        </feSpecularLighting>
                        <feComposite in="s" in2="goo" operator="in" result="sp" />
                        <feComposite in="goo" in2="sp" operator="arithmetic" k1="0" k2="0.8" k3="0.72" k4="0" />
                      </filter>
                    </defs>
                    <text
                      x="150"
                      y="60"
                      textAnchor="middle"
                      textLength="250"
                      lengthAdjust="spacingAndGlyphs"
                      fontFamily="'Arial Black','Helvetica Neue',Impact,system-ui,sans-serif"
                      fontWeight="900"
                      fontStyle="italic"
                      fontSize="58"
                      fill="none"
                      stroke={`url(#${uid}c)`}
                      strokeWidth="4.2"
                      strokeLinejoin="round"
                      filter={`url(#${uid}f)`}
                    >
                      {wordmark}
                    </text>
                  </svg>
                ) : null}
              </div>

              <svg
                className="ffl-pclip"
                viewBox="0 0 24 94"
                width={pcH * (24 / 94)}
                height={pcH}
                style={{top: -pcH * 0.13}}
                aria-hidden="true"
              >
                <defs>
                  <linearGradient ref={gradRef} id={`${uid}p`} x1="0" y1="0" x2="1" y2="0" gradientTransform="rotate(18 .5 .5)">
                    <stop offset="0" stopColor="#8fa6a0" />
                    <stop offset=".3" stopColor="#f6fcfb" />
                    <stop offset=".5" stopColor="#7c928d" />
                    <stop offset=".72" stopColor="#eef7f5" />
                    <stop offset="1" stopColor="#6c827d" />
                  </linearGradient>
                </defs>
                <path
                  d="M9 26V72a4.5 4.5 0 0 0 9 0V12a8 8 0 0 0-16 0V80a10 10 0 0 0 20 0V30"
                  fill="none"
                  stroke={`url(#${uid}p)`}
                  strokeWidth="2.1"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          </div>

          <div className="ffl-spine" style={{width: `${FOLDER_SPINE * 100}%`}} aria-hidden="true" />

          <svg
            ref={bclipRef}
            className="ffl-bclip"
            viewBox="0 0 120 64"
            width={bcW}
            height={bcW * (64 / 120)}
            style={{
              marginLeft: fw - bcW * (104 / 120),
              marginTop: fh * 0.415 - bcW * (32 / 120),
              transformOrigin: '80% 50%',
            }}
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`${uid}w`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#f3f9f8" />
                <stop offset=".5" stopColor="#8ba09b" />
                <stop offset="1" stopColor="#dfe9e7" />
              </linearGradient>
              <linearGradient id={`${uid}b`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#2c3532" />
                <stop offset=".35" stopColor="#0c0f0e" />
                <stop offset="1" stopColor="#1b211f" />
              </linearGradient>
              <linearGradient id={`${uid}g`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
                <stop offset=".5" stopColor="#ffffff" stopOpacity=".5" />
                <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
              </linearGradient>
              <clipPath id={`${uid}k`}>
                <path d="M76 5h30a5 5 0 0 1 5 5v44a5 5 0 0 1-5 5H76z" />
              </clipPath>
            </defs>
            <path
              d="M80 15C60 19 46 27 31 23.5a9 9 0 1 0 0 17C46 37 60 45 80 49"
              fill="none"
              stroke={`url(#${uid}w)`}
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <path d="M76 5h30a5 5 0 0 1 5 5v44a5 5 0 0 1-5 5H76z" fill={`url(#${uid}b)`} />
            <g clipPath={`url(#${uid}k)`}>
              <rect ref={glossRef} x="86" y="5" width="9" height="54" fill={`url(#${uid}g)`} />
            </g>
            <path d="M76 5v54" stroke="#3b4642" strokeWidth="1.4" />
          </svg>
        </div>
      </div>

      {showHint ? (
        <button
          type="button"
          className="ffl-hint"
          style={{bottom: layout ? layout.vp : 20, height: FOLDER_HINT_H}}
          aria-expanded={open}
          onClick={() => toggle()}
        >
          <i aria-hidden="true" />
          <TranslatedText text={open ? closeLabel : openLabel} />
        </button>
      ) : null}
    </div>
  );
}

export default FrostedFolderLookbook;
