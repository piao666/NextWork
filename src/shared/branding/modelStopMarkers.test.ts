import { describe, expect, test } from 'vitest';

import { stripModelStopMarkerTail } from './modelStopMarkers';

/** 现场（2026-11-04 客户机 c8ab49c5，glm-5.3）的尾部形态：正文后两个空行 + 标记。 */
const LEAKED_TAIL = '复盘自查（约20分钟）：对照三天验收标准逐条打勾。\n\n<PUNISH_STOP>';

describe('stripModelStopMarkerTail', () => {
  test('strips the leaked stop marker from the tail (2026-11-04 现场)', () => {
    expect(stripModelStopMarkerTail(LEAKED_TAIL))
      .toBe('复盘自查（约20分钟）：对照三天验收标准逐条打勾。');
  });

  test('strips trailing whitespace after the marker', () => {
    expect(stripModelStopMarkerTail('正文<PUNISH_STOP>\n')).toBe('正文');
  });

  test('strips repeated markers in one go', () => {
    expect(stripModelStopMarkerTail('正文\n<PUNISH_STOP><PUNISH_STOP>')).toBe('正文');
  });

  test('reduces a marker-only message to empty string', () => {
    expect(stripModelStopMarkerTail('<PUNISH_STOP>')).toBe('');
  });

  test('leaves clean text byte-identical (including trailing whitespace)', () => {
    expect(stripModelStopMarkerTail('正文。')).toBe('正文。');
    expect(stripModelStopMarkerTail('正文。 ')).toBe('正文。 ');
  });

  test('keeps markers discussed mid-text (not a leak, it is content)', () => {
    const content = '上游模型会泄出 <PUNISH_STOP> 这样的停止词';
    expect(stripModelStopMarkerTail(content)).toBe(content);
  });

  test('keeps an inline-code marker at the tail (user discussing the marker)', () => {
    const content = '这个 bug 的触发词是 `<PUNISH_STOP>`';
    expect(stripModelStopMarkerTail(content)).toBe(content);
  });

  test('keeps a fenced-code marker at the tail', () => {
    const content = '复现：\n```text\n<PUNISH_STOP>\n```';
    expect(stripModelStopMarkerTail(content)).toBe(content);
  });

  test('every streaming prefix of a leaked tail stays stable until the marker completes', () => {
    // 逐字推进：`<PUNISH_ST` / `<PUNISH_STOP`（无闭括号）等前缀都必须原样，
    // 只有闭括号落地那一刻才整段剥掉 —— 展示层没有中间误删态。
    for (let length = 0; length <= LEAKED_TAIL.length; length += 1) {
      const prefix = LEAKED_TAIL.slice(0, length);
      const output = stripModelStopMarkerTail(prefix);
      if (length < LEAKED_TAIL.length) {
        expect(output).toBe(prefix);
      } else {
        expect(output).toBe('复盘自查（约20分钟）：对照三天验收标准逐条打勾。');
      }
    }
  });
});
