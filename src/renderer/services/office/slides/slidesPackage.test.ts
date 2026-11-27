import { zipSync, type Zippable } from 'fflate';
import { describe, expect, test } from 'vitest';

import { OfficeFileError } from '../../../../shared/office/core/officeFile';
import { makeSlidesFixture, nodeXmlCodec } from '../../../../../tests/fixtures/slides';
import { readZipExpansion, SLIDES_EXPAND_LIMITS, SlidesPackage, SlidesPackageTooLargeError } from './slidesPackage';

const MB = 1024 * 1024;
/** Bytes that deflate to almost nothing, so a package can be small on disk and huge expanded. */
const zeros = (size: number): Uint8Array => new Uint8Array(size);

/** Rewrite the EOCD's entry count to the zip64 sentinel, as an archive with 65,535+ entries would. */
function markZip64(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  for (let offset = copy.byteLength - 22; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      view.setUint16(offset + 10, 0xffff, true);
      return copy;
    }
  }
  throw new Error('No EOCD to mark');
}

describe('zip expansion directory', () => {
  test('sums the declared uncompressed sizes without inflating', async () => {
    const bytes = await makeSlidesFixture();
    const expansion = readZipExpansion(bytes);
    // The fixture holds a real png plus its xml parts; 64 MB and 2000 parts are far above it.
    expect(expansion?.entries).toBeGreaterThan(0);
    expect(expansion!.expandedBytes).toBeLessThan(SLIDES_EXPAND_LIMITS.maxExpandedBytes);
    expect(expansion!.entries).toBeLessThan(SLIDES_EXPAND_LIMITS.maxParts);
  });

  test('treats a zip64 package as past every limit', async () => {
    const bytes = await makeSlidesFixture();
    expect(readZipExpansion(markZip64(bytes))?.expandedBytes).toBe(Number.POSITIVE_INFINITY);
  });

  test('reports nothing for bytes that are not a zip archive', () => {
    expect(readZipExpansion(new Uint8Array(0))).toBeUndefined();
    expect(readZipExpansion(new TextEncoder().encode('not a zip at all'))).toBeUndefined();
  });
});

describe('open admission', () => {
  test('opens a normal presentation', async () => {
    const pkg = SlidesPackage.open(await makeSlidesFixture(), nodeXmlCodec);
    expect(pkg.parts).toContain('ppt/presentation.xml');
  });

  test('refuses a package that would expand past the byte limit', () => {
    // 65 MB of zeros: the zip stays tiny, but `unzipSync` would expand it all on the main thread.
    const entries: Zippable = { 'ppt/media/huge.bin': [zeros(65 * MB), { level: 1 }] };
    const bytes = zipSync(entries);
    expect(bytes.byteLength).toBeLessThan(SLIDES_EXPAND_LIMITS.maxExpandedBytes);

    let thrown: unknown;
    try { SlidesPackage.open(bytes, nodeXmlCodec); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(SlidesPackageTooLargeError);
    expect((thrown as SlidesPackageTooLargeError).code).toBe(OfficeFileError.TooLarge);
  });

  test('refuses a package with too many parts', () => {
    const part = new TextEncoder().encode('<x/>');
    const entries: Zippable = {};
    for (let index = 0; index <= SLIDES_EXPAND_LIMITS.maxParts; index++) entries[`ppt/parts/part${index}.xml`] = [part, { level: 0 }];
    const bytes = zipSync(entries);

    let thrown: unknown;
    try { SlidesPackage.open(bytes, nodeXmlCodec); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(SlidesPackageTooLargeError);
    expect((thrown as SlidesPackageTooLargeError).code).toBe(OfficeFileError.TooLarge);
  });

  test('leaves bytes that are not a readable zip to unzipSync', () => {
    // No central directory to read: the gate steps aside and fflate rejects it instead.
    const bytes = new TextEncoder().encode('definitely not a zip');
    expect(readZipExpansion(bytes)).toBeUndefined();
    expect(() => SlidesPackage.open(bytes, nodeXmlCodec)).toThrow();
  });
});