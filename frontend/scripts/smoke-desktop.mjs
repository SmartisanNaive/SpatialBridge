import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = process.argv[2];
if (!executable) throw new Error('Usage: smoke-desktop.mjs <packaged executable>');
const temporary = await mkdtemp(path.join(tmpdir(), 'spatialbridge-app-'));
const output = path.join(frontend, 'release');
await mkdir(output, { recursive: true });
let application;
let origin;
try {
  application = await _electron.launch({
    executablePath: path.resolve(executable),
    env: { ...process.env, SPATIALBRIDGE_USER_DATA_DIR: temporary },
    timeout: 120_000,
  });
  const page = await application.firstWindow({ timeout: 120_000 });
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: /Switch to English/ }).waitFor();
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), temporary);
  origin = new URL(page.url()).origin;
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  const health = await page.evaluate(async () => (await fetch('/api/health')).json());
  assert.equal(health.status, 'ok');
  // Drive a user-visible action and verify the translated control changed.
  await page.getByRole('button', { name: /Switch to English/ }).click();
  await page.getByRole('button', { name: /切换为中文/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.translated-text'));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(output, 'desktop-smoke.png') });
  console.log('Packaged app opened, rendered, changed language and served its API:', origin);
} catch (error) {
  await copyFile(path.join(temporary, 'logs', 'desktop.log'), path.join(output, 'desktop-smoke.log')).catch(() => {});
  throw error;
} finally {
  if (application) await application.close();
  await rm(temporary, { recursive: true, force: true });
}
if (origin) {
  let reachable = true;
  try { await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }); }
  catch { reachable = false; }
  assert.equal(reachable, false, 'Backend must exit when the application closes');
}
console.log('Packaged Electron smoke check passed');
