import assert from 'node:assert/strict';
import test from 'node:test';
import {applyDesktopTitlebarAttribute, detectDesktopTitlebar} from '../src/desktopShell.ts';

test('detectDesktopTitlebar identifies the macOS Electron shell only', () => {
  assert.equal(detectDesktopTitlebar('Mozilla/5.0 Electron/45.6.0 SpatialBridgeDesktop/darwin'), 'macos');
  assert.equal(detectDesktopTitlebar('Mozilla/5.0 Electron/45.6.0 SpatialBridgeDesktop/win32'), 'none');
  assert.equal(detectDesktopTitlebar('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'none');
});

test('applyDesktopTitlebarAttribute sets and clears the root dataset attribute', () => {
  const dataset: Record<string, string | undefined> = {};
  const fakeDoc = {documentElement: {dataset: dataset as DOMStringMap}};

  assert.equal(applyDesktopTitlebarAttribute(fakeDoc, 'Electron SpatialBridgeDesktop/darwin'), 'macos');
  assert.equal(dataset.desktopTitlebar, 'macos');

  assert.equal(applyDesktopTitlebarAttribute(fakeDoc, 'Mozilla/5.0 Safari/605.1.15'), 'none');
  assert.equal(dataset.desktopTitlebar, undefined);
});
