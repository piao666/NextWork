import { describe, expect, test } from 'vitest';

import { flushSseRest, splitSseFrames } from './sseFrames';

/** 模拟流式读取：把整段文本按给定切点分 chunk，逐个喂给 splitSseFrames。 */
function feed(text: string, cuts: number[] = []): { frames: string[]; tail: string | null } {
  const chunks: string[] = [];
  let prev = 0;
  for (const cut of [...cuts, text.length]) {
    chunks.push(text.slice(prev, cut));
    prev = cut;
  }
  const frames: string[] = [];
  let rest = '';
  for (const chunk of chunks) {
    const out = splitSseFrames(rest + chunk);
    frames.push(...out.frames);
    rest = out.rest;
  }
  return { frames, tail: flushSseRest(rest) };
}

describe('splitSseFrames · F4 SSE 分帧', () => {
  const lf = 'data: {"a":1}\n\ndata: {"a":2}\n\ndata: [DONE]\n\n';
  const expected = {
    frames: ['data: {"a":1}', 'data: {"a":2}', 'data: [DONE]'],
    tail: null,
  };

  test('LF：三帧，无尾巴', () => {
    expect(feed(lf)).toEqual(expected);
  });

  test('CRLF：与 LF 结果完全一致（此前 \\r\\n\\r\\n 整段不切帧）', () => {
    expect(feed(lf.replace(/\n/g, '\r\n'))).toEqual(expected);
  });

  // 裸 CR 流末尾的单个 `\r` 可能是 `\r\n` 的前半，要等下一个 chunk 才能定夺，
  // 所以最后一帧会留在 tail 里、由流结束时的 flushSseRest 交出 —— 合并后等价。
  const merged = (r: { frames: string[]; tail: string | null }): string[] =>
    r.tail ? [...r.frames, r.tail] : r.frames;

  test('裸 CR 换行：同样兼容（末帧经 flush 交出）', () => {
    expect(merged(feed(lf.replace(/\n/g, '\r')))).toEqual(expected.frames);
  });

  test('LF 任意单切点：结果不变', () => {
    for (let cut = 1; cut < lf.length; cut++) {
      expect(feed(lf, [cut])).toEqual(expected);
    }
  });

  test('CRLF 任意单切点（含落在 \\r 与 \\n 之间）：不丢帧、不多帧', () => {
    const crlf = lf.replace(/\n/g, '\r\n');
    for (let cut = 1; cut < crlf.length; cut++) {
      expect(feed(crlf, [cut])).toEqual(expected);
    }
  });

  test('CRLF 任意两处切点：结果不变', () => {
    const crlf = lf.replace(/\n/g, '\r\n');
    for (let a = 1; a < crlf.length; a++) {
      for (let b = a + 1; b < crlf.length; b++) {
        expect(feed(crlf, [a, b])).toEqual(expected);
      }
    }
  });

  test('裸 CR 任意单切点：合并结果不变', () => {
    const cr = lf.replace(/\n/g, '\r');
    for (let cut = 1; cut < cr.length; cut++) {
      expect(merged(feed(cr, [cut]))).toEqual(expected.frames);
    }
  });

  test('尾部半帧（无空行收尾）：frames 不含它，flush 取出', () => {
    expect(feed('data: {"a":1}\n\ndata: {"a":2}')).toEqual({
      frames: ['data: {"a":1}'],
      tail: 'data: {"a":2}',
    });
  });

  test('单帧、从未出现空行：全部在 tail 里', () => {
    expect(feed('data: {"a":1}\r\n')).toEqual({ frames: [], tail: 'data: {"a":1}' });
  });

  test('空输入 / 纯空白', () => {
    expect(feed('')).toEqual({ frames: [], tail: null });
    expect(feed('\r\n\r\n')).toEqual({ frames: [''], tail: null });
  });

  test('多行 data 帧：帧内换行统一为 LF，不拆帧', () => {
    expect(feed('data: a\r\ndata: b\r\n\r\n').frames).toEqual(['data: a\ndata: b']);
  });

  test('flushSseRest：空白 → null；否则 trim 后返回', () => {
    expect(flushSseRest('')).toBeNull();
    expect(flushSseRest('  \r\n ')).toBeNull();
    expect(flushSseRest(' data: x \r\n')).toBe('data: x');
  });
});
