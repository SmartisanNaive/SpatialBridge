import {describe, expect, test} from 'bun:test';
import {chooseDefaultBrightfieldChannel, inspectTiffHeader, isTiffFilename, parseOmeChannels} from '../src/tiff';
import {localizeBackendStage} from '../src/flow';

function buildClassicTiffWithDescription(description: string, littleEndian = true, ifdAtEnd = false): Blob {
  const descBytes = new TextEncoder().encode(`${description}\0`);
  const ifdSize = 2 + 12 + 4;
  const ifdOffset = ifdAtEnd ? 8 + descBytes.length : 8;
  const descOffset = ifdAtEnd ? 8 : 8 + ifdSize;
  const totalSize = 8 + ifdSize + descBytes.length;
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint16(0, littleEndian ? 0x4949 : 0x4d4d, false);
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, ifdOffset, littleEndian);

  view.setUint16(ifdOffset, 1, littleEndian);
  view.setUint16(ifdOffset + 2, 270, littleEndian); // ImageDescription
  view.setUint16(ifdOffset + 4, 2, littleEndian); // ASCII
  view.setUint32(ifdOffset + 6, descBytes.length, littleEndian);
  view.setUint32(ifdOffset + 10, descOffset, littleEndian);
  view.setUint32(ifdOffset + 14, 0, littleEndian);
  bytes.set(descBytes, descOffset);
  return new Blob([buffer]);
}

function buildBigTiffWithDescription(description: string, littleEndian = true): Blob {
  const descBytes = new TextEncoder().encode(`${description}\0`);
  const ifdSize = 8 + 20 + 8;
  const ifdOffset = 16;
  const descOffset = ifdOffset + ifdSize;
  const buffer = new ArrayBuffer(descOffset + descBytes.length);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint16(0, littleEndian ? 0x4949 : 0x4d4d, false);
  view.setUint16(2, 43, littleEndian);
  view.setUint16(4, 8, littleEndian);
  view.setUint16(6, 0, littleEndian);
  view.setUint32(littleEndian ? 8 : 12, ifdOffset, littleEndian);

  view.setUint32(littleEndian ? ifdOffset : ifdOffset + 4, 1, littleEndian);
  const entry = ifdOffset + 8;
  view.setUint16(entry, 270, littleEndian);
  view.setUint16(entry + 2, 2, littleEndian);
  view.setUint32(littleEndian ? entry + 4 : entry + 8, descBytes.length, littleEndian);
  view.setUint32(littleEndian ? entry + 12 : entry + 16, descOffset, littleEndian);
  bytes.set(descBytes, descOffset);
  return new Blob([buffer]);
}

function buildMultiPageTiff(pageCount: number): Blob {
  const ifdSize = 2 + 12 + 4;
  const totalSize = 8 + pageCount * ifdSize;
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  view.setUint16(0, 0x4949, false);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  for (let i = 0; i < pageCount; i += 1) {
    const offset = 8 + i * ifdSize;
    view.setUint16(offset, 1, true);
    view.setUint16(offset + 2, 256, true);
    view.setUint16(offset + 4, 4, true);
    view.setUint32(offset + 6, 1, true);
    view.setUint32(offset + 10, 64, true);
    view.setUint32(offset + 14, i + 1 < pageCount ? offset + ifdSize : 0, true);
  }
  return new Blob([buffer]);
}

describe('TIFF / OME-XML header inspection', () => {
  test('detects tiff filename extensions', () => {
    expect(isTiffFilename('scan.ome.tif')).toBe(true);
    expect(isTiffFilename('scan.TIFF')).toBe(true);
    expect(isTiffFilename('scan.png')).toBe(false);
  });

  test('parses OME channels and prioritizes brightfield channel', () => {
    const xml = `
      <OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2015-01">
        <Image ID="Image:0">
          <Pixels SizeC="2" SizeX="100" SizeY="100">
            <Channel Color="16711680" Name="TCRED" />
            <Channel Color="16777215" Name="BF" />
          </Pixels>
        </Image>
      </OME>
    `;
    const parsed = parseOmeChannels(xml);
    expect(parsed.channelCount).toBe(2);
    expect(parsed.channels[0].name).toBe('TCRED');
    expect(parsed.channels[1].isBrightfield).toBe(true);
    expect(chooseDefaultBrightfieldChannel(parsed.channels)).toBe(1);
  });

  test('inspects classic TIFF and BigTIFF OME-XML headers without pixel decode', async () => {
    const xml = '<OME><Image><Pixels SizeC="2"><Channel Name="BF" Color="16777215"/><Channel Name="GFP" Color="65280"/></Pixels></Image></OME>';
    const classic = buildClassicTiffWithDescription(xml, true, true);
    const info1 = await inspectTiffHeader(classic);
    expect(info1).not.toBeNull();
    expect(info1?.isBigTiff).toBe(false);
    expect(info1?.channelCount).toBe(2);
    expect(info1?.defaultChannel).toBe(0);
    expect(info1?.channels.map((c) => c.name)).toEqual(['BF', 'GFP']);

    const big = buildBigTiffWithDescription(xml, false);
    const info2 = await inspectTiffHeader(big);
    expect(info2).not.toBeNull();
    expect(info2?.isBigTiff).toBe(true);
    expect(info2?.channelCount).toBe(2);
    expect(info2?.channels[1].name).toBe('GFP');
  });

  test('falls back to IFD page count for multi-page non-OME TIFF', async () => {
    const multi = buildMultiPageTiff(3);
    const info = await inspectTiffHeader(multi);
    expect(info?.channelCount).toBe(3);
    expect(info?.defaultChannel).toBe(0);
  });

  test('parses Nikon plain-text Plane descriptions for regular non-OME TIFF', () => {
    const desc = 'Metadata:\nPlane #1:\n Name: FITC\nPlane #2:\n Name: BF\n';
    const parsed = parseOmeChannels(desc);
    expect(parsed.channelCount).toBe(2);
    expect(parsed.channels[0].name).toBe('FITC');
    expect(parsed.channels[1].isBrightfield).toBe(true);
    expect(chooseDefaultBrightfieldChannel(parsed.channels)).toBe(1);
  });

  test('localizes OME-TIFF conversion backend stages', () => {
    expect(localizeBackendStage('转换 pre OME-TIFF（应用 LUT）并压缩为 PNG', 'en')).toBe(
      'Converting pre-acquisition OME-TIFF with LUT to PNG',
    );
    expect(localizeBackendStage('转换热图 TIFF 为 PNG：map.tif', 'en')).toBe('Converting heatmap TIFF to PNG');
  });
});
