import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDirectTypewriter } from './directTypewriter';

const TICK_MS = 16;

/** 推进若干拍，返回每次 sink 收到的最后一段文本。 */
const advance = (ticks: number): void => {
  for (let i = 0; i < ticks; i += 1) {
    vi.advanceTimersByTime(TICK_MS);
  }
};

describe('createDirectTypewriter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reveals text gradually instead of dumping the whole chunk at once', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('abcdef');
    expect(frames).toEqual([]);

    advance(1);
    expect(frames[frames.length - 1]).toBe('ab');

    advance(1);
    expect(frames[frames.length - 1]).toBe('abcd');

    advance(1);
    expect(frames[frames.length - 1]).toBe('abcdef');
    typewriter.stop();
  });

  it('flushes everything immediately when the stream ends', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('一段还没放完的回复');
    advance(1);
    expect(frames[frames.length - 1]?.length).toBeLessThan('一段还没放完的回复'.length);

    typewriter.flush();
    expect(frames[frames.length - 1]).toBe('一段还没放完的回复');
    typewriter.stop();
  });

  it('accelerates when the backlog grows so it never lags the model', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('x'.repeat(200));
    advance(1);
    // 积压远超阈值：第一拍就放出多于基础速率(2)的字数。
    expect(frames[frames.length - 1]!.length).toBeGreaterThan(2);
    typewriter.stop();
  });

  it('stops emitting after stop()', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('abcdef');
    advance(1);
    const before = frames.length;
    typewriter.stop();
    advance(5);
    expect(frames.length).toBe(before);
  });

  it('rewinds the visible position when the target text shrinks', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('abcdefgh');
    advance(3);
    typewriter.push('abc');
    expect(frames[frames.length - 1]).toBe('abc');

    typewriter.flush();
    expect(frames[frames.length - 1]).toBe('abc');
    typewriter.stop();
  });

  it('does nothing when there is no text to reveal', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('');
    advance(3);
    expect(frames).toEqual([]);
    typewriter.stop();
  });

  it('continues from an already visible prefix', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible), 'already');

    typewriter.push('already visible');
    advance(1);

    expect(frames[0]).toBe('already v');
    typewriter.stop();
  });

  it('does not split surrogate-pair characters', () => {
    const frames: string[] = [];
    const typewriter = createDirectTypewriter(visible => frames.push(visible));

    typewriter.push('A😀B');
    advance(1);

    expect(frames[0]).toBe('A😀');
    typewriter.stop();
  });
});
