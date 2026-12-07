import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { mergeArtifacts } from '../../scripts/merge-update-metadata.mjs';

test('collects ARM and Intel Mac and x64 Windows releases and preserves updater integrity', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'spatialbridge-release-'));
  try {
    const source = path.join(temporary, 'artifacts');
    const destination = path.join(temporary, 'release');
    for (const [platform, arch, extension] of [['mac', 'arm64', 'zip'], ['mac', 'x64', 'zip'], ['win', 'x64', 'exe']]) {
      const directory = path.join(source, `${platform}-${arch}`);
      await mkdir(directory, { recursive: true });
      const name = `SpatialBridge-0.1.0-${platform}-${arch}.${extension}`;
      const bytes = Buffer.from(`${platform}-${arch}`);
      await writeFile(path.join(directory, name), bytes);
      await writeFile(path.join(directory, platform === 'mac' ? 'latest-mac.yml' : 'latest.yml'), stringify({
        version: '0.1.0', files: [{ url: name, sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length }],
        path: name, sha512: createHash('sha512').update(bytes).digest('base64'),
      }));
    }
    await mergeArtifacts(source, destination);
    const mac = parse(await readFile(path.join(destination, 'latest-mac.yml'), 'utf8'));
    expect(mac.files.map((file: { url: string }) => file.url).sort()).toEqual([
      'SpatialBridge-0.1.0-mac-arm64.zip',
      'SpatialBridge-0.1.0-mac-x64.zip',
    ]);
    for (const arch of ['arm64', 'x64']) {
      expect(await readFile(path.join(destination, `SpatialBridge-0.1.0-mac-${arch}.zip`), 'utf8')).toBe(`mac-${arch}`);
    }
    const sums = await readFile(path.join(destination, 'SHA256SUMS'), 'utf8');
    expect(sums.trim().split('\n')).toHaveLength(5);
    await writeFile(path.join(source, 'win-x64', 'SpatialBridge-0.1.0-win-x64.exe'), 'corrupt');
    await expect(mergeArtifacts(source, destination)).rejects.toThrow('checksum mismatch');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
