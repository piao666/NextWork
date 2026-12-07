import { describe, expect, test } from 'vitest';

import { normalizeWidgetText } from './widgetTextNormalize';

const wrap = (inner: string) => `<svg viewBox="0 0 100 100">${inner}</svg>`;

describe('normalizeWidgetText', () => {
  test('现场写法：style 末尾的 text-anchor="middle" 改成 CSS 声明，并保留后面的属性', () => {
    const bad = wrap('<g style="fill:red;font-size:12px;text-anchor="middle" transform="rotate(-90 20 160)"><text x="1" y="2">a</text></g>');
    const result = normalizeWidgetText(bad);
    expect(result.fixed).toBe(1);
    expect(result.code).toContain('style="fill:red;font-size:12px;text-anchor:middle" transform="rotate(-90 20 160)"');
  });

  test('写坏的声明后面还有别的声明：丢掉多出来的引号', () => {
    const result = normalizeWidgetText(wrap('<g style="font-size:12px;text-anchor="middle";fill:red"><text x="1" y="2">a</text></g>'));
    expect(result.fixed).toBe(1);
    expect(result.code).toContain('style="font-size:12px;text-anchor:middle;fill:red"');
  });

  test('同一个 style 里连着写坏多条：一次修完', () => {
    const result = normalizeWidgetText(wrap('<g style="fill:red;text-anchor="middle";dominant-baseline="central" data-x="1"><text x="1" y="2">a</text></g>'));
    expect(result.fixed).toBe(2);
    expect(result.code).toContain('style="fill:red;text-anchor:middle;dominant-baseline:central" data-x="1"');
  });

  test('开了引号没闭合、后面的声明接着写进去（2026-11-30 诊断包 ab1cc7b3）', () => {
    const bad = wrap('<g style="font-size:12px;fill:var(--ok);text-anchor="middle;dominant-baseline:central"><text x="1" y="2">是</text></g>');
    const result = normalizeWidgetText(bad);
    expect(result.fixed).toBe(1);
    expect(result.code).toContain('style="font-size:12px;fill:var(--ok);text-anchor:middle;dominant-baseline:central">');
  });

  test('正确的写法原样不动，独立属性 text-anchor="middle" 也不动', () => {
    const ok = wrap('<g style="font-size:12px;text-anchor:middle"><text x="1" y="2" text-anchor="middle">a</text></g>');
    expect(normalizeWidgetText(ok)).toEqual({ code: ok, fixed: 0 });
  });

  test('不碰配色等非文字排版属性', () => {
    const odd = wrap('<g style="fill="red"><text x="1" y="2">a</text></g>');
    expect(normalizeWidgetText(odd)).toEqual({ code: odd, fixed: 0 });
  });

  test('不是 SVG 的内容原样返回', () => {
    expect(normalizeWidgetText('<div style="a;text-anchor="middle"">x</div>')).toEqual({
      code: '<div style="a;text-anchor="middle"">x</div>',
      fixed: 0,
    });
  });

  test('源码里不能混入控制字符（曾因非原始字符串把 \b 写成退格）', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./widgetTextNormalize.ts', import.meta.url), 'utf8');
    expect([...source].filter((ch) => ch.charCodeAt(0) < 32 && !'\t\n\r'.includes(ch))).toEqual([]);
  });
});
