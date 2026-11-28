import { describe, expect, it, vi } from 'vitest';

import { runChunked, SHEET_PREVIEW_CHUNK_MS } from './sheetPreviewParse';

/** 烧掉指定毫秒的同步 CPU（模拟单元格物化）。 */
function burn(ms: number): void {
  const start = performance.now();
  while (performance.now() - start < ms) { /* busy */ }
}

describe('runChunked', () => {
  it('processes every item in order', async () => {
    const seen: number[] = [];
    const done = await runChunked([1, 2, 3, 4, 5], item => { seen.push(item); });
    expect(done).toBe(true);
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it('yields to the event loop between time-budgeted chunks', async () => {
    // 每项烧 10ms、预算 24ms → 每 3 项让出一拍。让出用 setTimeout(0)，
    // 一个先排队的定时器回调必须能在循环中途插进来执行。
    const order: string[] = [];
    setTimeout(() => order.push('timer'), 0);
    const items = Array.from({ length: 12 }, (_, i) => i);
    await runChunked(items, () => { burn(10); order.push('item'); });
    const firstTimer = order.indexOf('timer');
    expect(firstTimer).toBeGreaterThan(0);
    expect(firstTimer).toBeLessThan(items.length);
    expect(order.filter(entry => entry === 'item')).toHaveLength(12);
  });

  it('stops after a yield when shouldAbort turns true', async () => {
    let abort = false;
    let processed = 0;
    const done = await runChunked(Array.from({ length: 100 }, (_, i) => i), () => {
      burn(10);
      processed++;
      if (processed === 5) abort = true;
    }, { shouldAbort: () => abort });
    expect(done).toBe(false);
    expect(processed).toBeLessThan(100);
  });

  it('runs small workloads synchronously without yielding', async () => {
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const before = spy.mock.calls.length;
    await runChunked([1, 2, 3], () => {});
    // 3 个空操作远低于 24ms 预算：不应触发让出用的 setTimeout(0)。
    const yields = spy.mock.calls.slice(before).filter(call => call[1] === 0);
    expect(yields).toHaveLength(0);
    spy.mockRestore();
  });

  it('exposes a sub-frame chunk budget', () => {
    expect(SHEET_PREVIEW_CHUNK_MS).toBeGreaterThan(0);
    expect(SHEET_PREVIEW_CHUNK_MS).toBeLessThanOrEqual(32);
  });
});
