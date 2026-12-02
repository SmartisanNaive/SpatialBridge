import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';

async function digestFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

export async function mergeArtifacts(source, destination) {
  await mkdir(destination, { recursive: true });
  const assets = new Map();
  const metadata = new Map();
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { await visit(file); continue; }
      if (!entry.isFile()) throw new Error(`Unexpected artifact: ${file}`);
      if (/^latest.*\.yml$/.test(entry.name)) {
        const value = parse(await readFile(file, 'utf8'));
        if (typeof value?.version !== 'string' || !Array.isArray(value.files) || !value.files.length) {
          throw new Error(`Invalid update metadata: ${file}`);
        }
        const existing = metadata.get(entry.name);
        if (existing && existing.version !== value.version) throw new Error('Update versions do not match');
        if (existing) existing.files.push(...value.files);
        else metadata.set(entry.name, value);
      } else if (/\.(dmg|zip|exe|blockmap)$/.test(entry.name)) {
        if (assets.has(entry.name)) throw new Error(`Duplicate artifact: ${entry.name}`);
        assets.set(entry.name, file);
      }
    }
  }
  await visit(source);
  if (!metadata.has('latest.yml') || !metadata.has('latest-mac.yml')) {
    throw new Error('Both Windows and macOS update metadata are required');
  }
  if (new Set([...metadata.values()].map((value) => value.version)).size !== 1) {
    throw new Error('Platform update versions do not match');
  }
  for (const [name, value] of metadata) {
    const seen = new Set();
    for (const file of value.files) {
      if (typeof file.url !== 'string' || path.basename(file.url) !== file.url || !assets.has(file.url)) {
        throw new Error(`Missing or invalid update asset: ${file.url}`);
      }
      if (seen.has(file.url)) throw new Error(`Duplicate update URL: ${file.url}`);
      seen.add(file.url);
      if (await digestFile(assets.get(file.url), 'sha512', 'base64') !== file.sha512) {
        throw new Error(`Update checksum mismatch: ${file.url}`);
      }
    }
    await writeFile(path.join(destination, name), stringify(value));
  }
  for (const [name, file] of assets) await copyFile(file, path.join(destination, name));
  const checksums = [];
  for (const name of [...assets.keys(), ...metadata.keys()].sort()) {
    checksums.push(`${await digestFile(path.join(destination, name), 'sha256', 'hex')}  ${name}`);
  }
  await writeFile(path.join(destination, 'SHA256SUMS'), checksums.join('\n') + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) throw new Error('Usage: merge-update-metadata.mjs <artifacts> <release>');
  await mergeArtifacts(path.resolve(source), path.resolve(destination));
}
