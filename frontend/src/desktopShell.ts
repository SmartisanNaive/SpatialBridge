export type DesktopTitlebarPlatform = 'macos' | 'none';

const MAC_DESKTOP_RE = /\bSpatialBridgeDesktop\/darwin\b/;

/** Detect whether the page runs inside an integrated desktop titlebar shell. */
export function detectDesktopTitlebar(userAgent: string): DesktopTitlebarPlatform {
  return MAC_DESKTOP_RE.test(userAgent) ? 'macos' : 'none';
}

/** Synchronize desktop titlebar dataset attributes on the root element before first paint. */
export function applyDesktopTitlebarAttribute(
  doc: {documentElement: {dataset: DOMStringMap}} | undefined = typeof document !== 'undefined' ? document : undefined,
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): DesktopTitlebarPlatform {
  const platform = detectDesktopTitlebar(userAgent);
  if (doc) {
    if (platform === 'none') {
      delete doc.documentElement.dataset.desktopTitlebar;
    } else {
      doc.documentElement.dataset.desktopTitlebar = platform;
    }
  }
  return platform;
}
