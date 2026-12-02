import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { Backend, isAppUrl, parseBackendPort, releasePage } from '../backend';

const fixture = fileURLToPath(new URL('./fixture-backend.ts', import.meta.url));

describe('desktop backend lifecycle', () => {
  test('accepts only the owned origin for navigation', () => {
    expect(isAppUrl('http://127.0.0.1:8000/project/1', 'http://127.0.0.1:8000')).toBe(true);
    for (const url of ['http://127.0.0.1:8001', 'http://127.0.0.1.evil.test:8000', 'file:///tmp/test', 'javascript:alert(1)']) {
      expect(isAppUrl(url, 'http://127.0.0.1:8000')).toBe(false);
    }
    expect(releasePage('1.2.3')).toBe('https://github.com/SmartisanNaive/SpatialBridge/releases/tag/v1.2.3');
  });

  test('validates the backend handshake', () => {
    expect(parseBackendPort('other log line')).toBeUndefined();
    expect(parseBackendPort('SPATIALBRIDGE_DESKTOP {"port":12345}')).toBe(12345);
    for (const port of [0, 65536, '8000', 1.5, null]) {
      expect(() => parseBackendPort(`SPATIALBRIDGE_DESKTOP ${JSON.stringify({ port })}`)).toThrow();
    }
  });

  test('waits for matching instance health and stops through the parent pipe', async () => {
    let unexpectedExit = false;
    const backend = new Backend(() => {});
    try {
      const origin = await backend.start(process.execPath, [fixture], process.cwd(), () => { unexpectedExit = true; });
      expect(new URL(origin).hostname).toBe('127.0.0.1');
      expect((await fetch(origin + '/api/desktop/health')).ok).toBe(true);
    } finally { await backend.stop(); }
    expect(unexpectedExit).toBe(false);
  });

  test('reports a process that fails during startup', async () => {
    const backend = new Backend(() => {});
    try {
      await expect(backend.start(process.execPath, ['-e', 'process.exit(7)'], process.cwd(), () => {})).rejects.toThrow('startup (7)');
    } finally { await backend.stop(); }
  });
});
