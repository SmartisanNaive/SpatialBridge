// Lightweight pure-TS TIFF / BigTIFF / OME-XML header sniffer.
// Reads only header/IFD/description slices (a few KB) so multi-gigabyte
// OME-TIFF files can expose their channel names without decoding pixel data.

export type TiffChannel = {
  index: number;
  name: string | null;
  color: number | null;
  isBrightfield: boolean;
};

export type TiffInfo = {
  isBigTiff: boolean;
  channelCount: number;
  defaultChannel: number;
  channels: TiffChannel[];
};

const BRIGHTFIELD_RE = /(?:^|[^a-z])(bf|bright[\s_-]*field|transmitted|dia|tl|td|phase|ph)(?:[^a-z]|$)|明场/i;

export function isTiffFilename(name: string): boolean {
  return /\.tiff?$/i.test(name);
}

function readUint64(view: DataView, offset: number, littleEndian: boolean): number | null {
  const low = view.getUint32(littleEndian ? offset : offset + 4, littleEndian);
  const high = view.getUint32(littleEndian ? offset + 4 : offset, littleEndian);
  const value = high * 4294967296 + low;
  return Number.isSafeInteger(value) ? value : null;
}

function isWhiteOmeColor(color: number | null): boolean {
  return color === -1 || color === 0xffffff || color === 0xffffffff;
}

export function chooseDefaultBrightfieldChannel(channels: TiffChannel[]): number {
  const bf = channels.find((item) => item.isBrightfield);
  if (bf) return bf.index;
  const white = channels.find((item) => isWhiteOmeColor(item.color));
  if (white) return white.index;
  return 0;
}

export function parseOmeChannels(omeXml: string): {channelCount: number | null; channels: TiffChannel[]} {
  if (!omeXml) {
    return {channelCount: null, channels: []};
  }
  if (!omeXml.includes('<OME') && !omeXml.includes('<Pixels')) {
    // Support Nikon NIS-Elements plain-text multi-plane ImageDescription on non-OME TIFF exports.
    if (omeXml.includes('Plane #')) {
      const blocks = omeXml.split(/Plane\s*#\s*\d+\s*:/);
      const channels: TiffChannel[] = [];
      for (let i = 1; i < blocks.length; i += 1) {
        const nameMatch = blocks[i].match(/^\s*Name\s*:\s*(.+)$/m);
        const name = nameMatch ? nameMatch[1].trim() || null : null;
        channels.push({
          index: channels.length,
          name,
          color: null,
          isBrightfield: Boolean(name && BRIGHTFIELD_RE.test(name)),
        });
      }
      if (channels.length > 0) return {channelCount: channels.length, channels};
    }
    return {channelCount: null, channels: []};
  }
  const pixelsMatch = omeXml.match(/<(?:\w+:)?Pixels\b([^>]*)>/i);
  let declaredCount: number | null = null;
  if (pixelsMatch) {
    const sizeCMatch = pixelsMatch[1].match(/\bSizeC\s*=\s*["'](\d+)["']/i);
    if (sizeCMatch) {
      const parsed = Number.parseInt(sizeCMatch[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) declaredCount = parsed;
    }
  }
  const channels: TiffChannel[] = [];
  const channelRegex = /<(?:\w+:)?Channel\b([^>]*)\/?>/gi;
  for (const match of omeXml.matchAll(channelRegex)) {
    const attrs = match[1];
    const nameMatch = attrs.match(/\bName\s*=\s*["']([^"']*)["']/i);
    const colorMatch = attrs.match(/\bColor\s*=\s*["'](-?\d+)["']/i);
    const rawName = nameMatch ? nameMatch[1].trim() : '';
    const name = rawName || null;
    const color = colorMatch ? Number.parseInt(colorMatch[1], 10) : null;
    channels.push({
      index: channels.length,
      name,
      color: color !== null && Number.isFinite(color) ? color : null,
      isBrightfield: Boolean(name && BRIGHTFIELD_RE.test(name)),
    });
  }
  return {channelCount: declaredCount ?? (channels.length || null), channels};
}

export async function inspectTiffHeader(file: Blob): Promise<TiffInfo | null> {
  try {
    if (file.size < 8) return null;
    const headerBuf = await file.slice(0, 16).arrayBuffer();
    const header = new DataView(headerBuf);
    const bom = header.getUint16(0, false);
    const littleEndian = bom === 0x4949 ? true : bom === 0x4d4d ? false : null;
    if (littleEndian === null) return null;

    const version = header.getUint16(2, littleEndian);
    const isBigTiff = version === 43;
    if (version !== 42 && !isBigTiff) return null;

    let ifdOffset: number | null;
    if (isBigTiff) {
      if (headerBuf.byteLength < 16) return null;
      if (header.getUint16(4, littleEndian) !== 8 || header.getUint16(6, littleEndian) !== 0) return null;
      ifdOffset = readUint64(header, 8, littleEndian);
    } else {
      ifdOffset = header.getUint32(4, littleEndian);
    }
    if (ifdOffset === null || ifdOffset < 8 || ifdOffset >= file.size) return null;

    const countBytes = isBigTiff ? 8 : 2;
    const entrySize = isBigTiff ? 20 : 12;
    const maxIfdBytes = 16384;
    const ifdSlice = await file.slice(ifdOffset, Math.min(file.size, ifdOffset + maxIfdBytes)).arrayBuffer();
    if (ifdSlice.byteLength < countBytes) return null;
    const ifdView = new DataView(ifdSlice);
    const rawEntryCount = isBigTiff
      ? readUint64(ifdView, 0, littleEndian)
      : ifdView.getUint16(0, littleEndian);
    if (rawEntryCount === null || rawEntryCount <= 0 || rawEntryCount > 512) return null;

    const neededBytes = countBytes + rawEntryCount * entrySize;
    let fullIfdView = ifdView;
    if (neededBytes > ifdSlice.byteLength && ifdOffset + neededBytes <= file.size) {
      const larger = await file.slice(ifdOffset, ifdOffset + neededBytes).arrayBuffer();
      fullIfdView = new DataView(larger);
    }

    let descriptionText = '';
    for (let i = 0; i < rawEntryCount; i += 1) {
      const entryOffset = countBytes + i * entrySize;
      if (entryOffset + entrySize > fullIfdView.byteLength) break;
      const tag = fullIfdView.getUint16(entryOffset, littleEndian);
      if (tag !== 270) continue; // ImageDescription
      const fieldType = fullIfdView.getUint16(entryOffset + 2, littleEndian);
      const count = isBigTiff
        ? readUint64(fullIfdView, entryOffset + 4, littleEndian)
        : fullIfdView.getUint32(entryOffset + 4, littleEndian);
      if (fieldType !== 2 || count === null || count <= 0 || count > 4 * 1024 * 1024) break;
      const inlineLimit = isBigTiff ? 8 : 4;
      const valueFieldOffset = entryOffset + (isBigTiff ? 12 : 8);
      let rawBytes: Uint8Array;
      if (count <= inlineLimit) {
        rawBytes = new Uint8Array(fullIfdView.buffer, fullIfdView.byteOffset + valueFieldOffset, count);
      } else {
        const valueOffset = isBigTiff
          ? readUint64(fullIfdView, valueFieldOffset, littleEndian)
          : fullIfdView.getUint32(valueFieldOffset, littleEndian);
        if (valueOffset === null || valueOffset + count > file.size) break;
        const descBuf = await file.slice(valueOffset, valueOffset + count).arrayBuffer();
        rawBytes = new Uint8Array(descBuf);
      }
      descriptionText = new TextDecoder('utf-8', {fatal: false}).decode(rawBytes).replace(/\0+$/, '');
      break;
    }

    const parsed = parseOmeChannels(descriptionText);
    let channelCount = parsed.channelCount ?? 0;

    // Fallback for multi-page non-OME TIFFs: walk IFD chain up to 16 pages.
    if (channelCount === 0) {
      let pageCount = 1;
      let cursor: number = ifdOffset;
      for (let step = 0; step < 16; step += 1) {
        const hdrBuf = await file.slice(cursor, Math.min(file.size, cursor + countBytes)).arrayBuffer();
        if (hdrBuf.byteLength < countBytes) break;
        const hdrView = new DataView(hdrBuf);
        const entries = isBigTiff ? readUint64(hdrView, 0, littleEndian) : hdrView.getUint16(0, littleEndian);
        if (entries === null) break;
        const nextPtrOffset: number = cursor + countBytes + entries * entrySize;
        const nextPtrSize = isBigTiff ? 8 : 4;
        if (nextPtrOffset + nextPtrSize > file.size) break;
        const nextBuf: ArrayBuffer = await file.slice(nextPtrOffset, nextPtrOffset + nextPtrSize).arrayBuffer();
        const nextView = new DataView(nextBuf);
        const nextOffset: number | null = isBigTiff
          ? readUint64(nextView, 0, littleEndian)
          : nextView.getUint32(0, littleEndian);
        if (!nextOffset || nextOffset === cursor || nextOffset >= file.size) break;
        pageCount += 1;
        cursor = nextOffset;
      }
      channelCount = pageCount;
    }

    const total = Math.max(1, channelCount);
    const channels: TiffChannel[] = Array.from({length: total}, (_, index) => {
      const existing = parsed.channels[index];
      if (existing) return {...existing, index};
      return {index, name: null, color: null, isBrightfield: false};
    });
    return {
      isBigTiff,
      channelCount: total,
      defaultChannel: chooseDefaultBrightfieldChannel(channels),
      channels,
    };
  } catch {
    return null;
  }
}
