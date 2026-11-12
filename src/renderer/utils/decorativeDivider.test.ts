import { describe, expect, test } from 'vitest';

import { stripTrailingDecorativeRules } from './decorativeDivider';

/** 客户机实报原文(诊断包 7e16bbaf 第 43 条 assistant 消息末尾)。 */
const REPORTED_TAIL = [
  '---',
  '<div align="center">',
  '✨ ═══════════════════════════ ✨',
  '🎉 **今日推荐已完成** 🎉',
  '✨ ═══════════════════════════ ✨',
  '</div>',
].join('\n');

describe('stripTrailingDecorativeRules', () => {
  test('剥掉实报尾部的手打框线,保留标语与居中块', () => {
    const body = '1. 某明星结婚\n2. 某综艺收官';
    const out = stripTrailingDecorativeRules(`${body}\n\n${REPORTED_TAIL}`);

    expect(out).toBe(
      [body, '', '<div align="center">', '🎉 **今日推荐已完成** 🎉', '</div>'].join('\n'),
    );
    expect(out).not.toContain('═');
    expect(out).not.toContain('---');
  });

  test('末尾单条 markdown 水平线也剥', () => {
    expect(stripTrailingDecorativeRules('正文\n\n---')).toBe('正文');
    expect(stripTrailingDecorativeRules('正文\n\n***\n___')).toBe('正文');
  });

  test('正文中间的分隔线不动', () => {
    const text = '第一段\n\n---\n\n第二段';
    expect(stripTrailingDecorativeRules(text)).toBe(text);
  });

  test('代码围栏里的等号分隔不剥', () => {
    const text = ['说明', '```', '=======', '```'].join('\n');
    expect(stripTrailingDecorativeRules(text)).toBe(text);
  });

  test('纯标语块(无装饰行)原样返回', () => {
    const text = '<div align="center">\n🎉 今日推荐已完成 🎉\n</div>';
    expect(stripTrailingDecorativeRules(text)).toBe(text);
  });

  test('整条只有装饰线时退回原文,不把回复吃空', () => {
    expect(stripTrailingDecorativeRules('---')).toBe('---');
  });

  test('单个破折号/间隔点不算装饰', () => {
    const text = '推荐完毕 —\n结语 ·';
    expect(stripTrailingDecorativeRules(text)).toBe(text);
  });

  test('末尾表格不被误伤', () => {
    const text = ['| 标题 | 热度 |', '| --- | --- |', '| 某某 | 98 |'].join('\n');
    expect(stripTrailingDecorativeRules(text)).toBe(text);
  });
});
