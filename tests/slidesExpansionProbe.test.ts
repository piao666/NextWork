/**
 * 冻结点实测 · Slides 展开闸零成本核验（方案 §7.1 硬约束 3）。
 *
 * 不启动应用，直接调用生产代码 readZipExpansion / SlidesPackage.open：
 *   1. 对 gen_samples.py 产出的全部梯度样本读中央目录，记录展开体积/parts/耗时；
 *   2. 现场构造三类「压缩闸放行、展开闸必须拒」的对抗样本：
 *      a. 65MB 零字节单 part（高压缩比，磁盘 <8MB）→ 展开字节闸拒
 *      b. 2001 个微 part → parts 闸拒
 *      c. zip64 哨兵 → 一律拒
 *   3. 边界样本：63MB 展开（<64MB 应放行目录扫描）、1999 parts（应放行）。
 *
 * 跑法（仓库根，Node 24）：
 *   npx vitest run tests/slidesExpansionProbe.test.ts
 * 结果落盘 output/freeze-test/expansion-results.json，供回写方案 §7。
 * 梯度样本缺失时该用例跳过（先跑 output/freeze-test/gen_samples.py）。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Zippable,zipSync } from 'fflate';
import { describe, expect, test } from 'vitest';

import {
  readZipExpansion, SLIDES_EXPAND_LIMITS, SlidesPackage, SlidesPackageTooLargeError,
} from '../src/renderer/services/office/slides/slidesPackage';
import { OfficeFileError } from '../src/shared/office/core/officeFile';
import { nodeXmlCodec } from './fixtures/slides';

const MB = 1024 * 1024;
const FREEZE_DIR = join(__dirname, '..', 'output', 'freeze-test');
const zeros = (size: number): Uint8Array => new Uint8Array(size);
const results: Record<string, unknown>[] = [];

function markZip64(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  for (let offset = copy.byteLength - 22; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      view.setUint16(offset + 10, 0xffff, true);
      return copy;
    }
  }
  throw new Error('No EOCD');
}

describe('freeze-point: slides expansion gate (zero-inflation directory scan)', () => {
  test.skipIf(!existsSync(join(FREEZE_DIR, 'slides')))(
    'gradient samples from gen_samples.py stay within expansion limits and scan fast', () => {
    const dir = join(FREEZE_DIR, 'slides');
    for (const name of readdirSync(dir).filter(n => n.endsWith('.pptx'))) {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const t0 = performance.now();
      const expansion = readZipExpansion(bytes)!;
      const scanMs = performance.now() - t0;
      results.push({
        file: `slides/${name}`, diskBytes: bytes.byteLength,
        expandedBytes: expansion.expandedBytes, entries: expansion.entries,
        directoryScanMs: Number(scanMs.toFixed(2)),
        withinLimits: expansion.expandedBytes <= SLIDES_EXPAND_LIMITS.maxExpandedBytes
          && expansion.entries <= SLIDES_EXPAND_LIMITS.maxParts,
      });
      expect(expansion.expandedBytes).toBeLessThanOrEqual(SLIDES_EXPAND_LIMITS.maxExpandedBytes);
      expect(expansion.entries).toBeLessThanOrEqual(SLIDES_EXPAND_LIMITS.maxParts);
      // 目录扫描是纯 EOCD+中央目录遍历，任何样本都应 <50ms（零解压成本主张的实证）
      expect(scanMs).toBeLessThan(50);
    }
  });

  test('adversarial: 65MB-of-zeros single part is refused by the byte gate', () => {
    const entries: Zippable = { 'ppt/media/huge.bin': [zeros(65 * MB), { level: 1 }] };
    const bytes = zipSync(entries);
    expect(bytes.byteLength).toBeLessThan(8 * MB); // 压缩闸放行
    const expansion = readZipExpansion(bytes)!;
    let thrown: unknown;
    try { SlidesPackage.open(bytes, nodeXmlCodec); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(SlidesPackageTooLargeError);
    expect((thrown as SlidesPackageTooLargeError).code).toBe(OfficeFileError.TooLarge);
    results.push({ case: '65MB-zeros', diskBytes: bytes.byteLength,
      expandedBytes: expansion.expandedBytes, refused: true, gate: 'expandedBytes' });
  });

  test('adversarial: 2001 tiny parts are refused by the parts gate', () => {
    const part = new TextEncoder().encode('<x/>');
    const entries: Zippable = {};
    for (let i = 0; i <= SLIDES_EXPAND_LIMITS.maxParts; i++) entries[`ppt/parts/p${i}.xml`] = [part, { level: 0 }];
    const bytes = zipSync(entries);
    let thrown: unknown;
    try { SlidesPackage.open(bytes, nodeXmlCodec); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(SlidesPackageTooLargeError);
    results.push({ case: '2001-parts', diskBytes: bytes.byteLength, refused: true, gate: 'maxParts' });
  });

  test('adversarial: zip64 sentinel is refused outright', () => {
    const bytes = markZip64(zipSync({ 'ppt/media/x.bin': [zeros(MB), { level: 1 }] }));
    expect(readZipExpansion(bytes)?.expandedBytes).toBe(Number.POSITIVE_INFINITY);
    let thrown: unknown;
    try { SlidesPackage.open(bytes, nodeXmlCodec); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(SlidesPackageTooLargeError);
    results.push({ case: 'zip64-sentinel', refused: true, gate: 'zip64' });
  });

  test('boundary: 63MB expanded and 1999 parts pass the directory gate', () => {
    const ok1 = zipSync({ 'ppt/media/big.bin': [zeros(63 * MB), { level: 1 }] });
    const e1 = readZipExpansion(ok1)!;
    expect(e1.expandedBytes).toBeLessThanOrEqual(SLIDES_EXPAND_LIMITS.maxExpandedBytes);
    const entries: Zippable = {};
    const part = new TextEncoder().encode('<x/>');
    for (let i = 0; i < 1999; i++) entries[`ppt/parts/p${i}.xml`] = [part, { level: 0 }];
    const e2 = readZipExpansion(zipSync(entries))!;
    expect(e2.entries).toBeLessThanOrEqual(SLIDES_EXPAND_LIMITS.maxParts);
    results.push({ case: 'boundary-63MB-1999parts', refused: false });
    if (existsSync(FREEZE_DIR)) writeFileSync(join(FREEZE_DIR, 'expansion-results.json'), JSON.stringify(results, null, 2));
  });
});