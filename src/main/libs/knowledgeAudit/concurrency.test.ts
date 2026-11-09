import { describe, expect, test } from 'vitest';

import { mapLimit } from './concurrency';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('mapLimit', () => {
  test('caps in-flight work at the limit and preserves output order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 10 }, (_, index) => index);

    const results = await mapLimit(items, 4, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(5);
      inFlight -= 1;
      return item * 2;
    });

    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
    // 结果按下标放回：输出与顺序跑一致。
    expect(results).toEqual(items.map((item) => item * 2));
  });

  test('stops launching new work after a failure and rethrows the lowest-index error', async () => {
    const started: number[] = [];
    const error = await mapLimit([0, 1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      if (item === 0) throw new Error('boom-0');
      if (item === 1) throw new Error('boom-1');
      await sleep(5);
      return item;
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('boom-0');
    // 出错后不再启动新任务：后续的 4、5 不会被碰到。
    expect(started).not.toContain(4);
    expect(started).not.toContain(5);
  });

  test('handles an empty list without spawning work', async () => {
    await expect(mapLimit([], 4, async () => 1)).resolves.toEqual([]);
  });
});
