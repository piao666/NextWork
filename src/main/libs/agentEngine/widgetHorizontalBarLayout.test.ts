import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { fixWidgetGroupedBarLayout } from './widgetGroupedBarLayout';
import { fixWidgetHorizontalBarLayout, niceValueAxis } from './widgetHorizontalBarLayout';

/**
 * 2026-11-28 诊断包 4f3b8cc6「2026年春节长线与家庭出游结构」：现场两版 SVG 原样搬过来。
 * 第一版（cv_7040e…）：柱的 y 按竖向比例尺编码数值，68 / 59.6 两根柱叠在一起，
 * 类目标签等距放在 y=80/160/240、右对齐在 x=52 伸出画布，数值刻度画在竖轴上。
 */
const FIRST_DRAFT = [
  '<svg data-chart="bar" viewBox="0 0 680 300" width="100%" style="max-width:680px;display:block;margin:0 auto" role="img" aria-label="2026年春节长线与家庭出游结构">',
  '<g style="font-family:var(--font-body)">',
  '<text x="52" y="80" text-anchor="end" font-size="12" fill="var(--muted)">家庭亲子客群</text>',
  '<text x="52" y="160" text-anchor="end" font-size="12" fill="var(--muted)">5天以上长线订单</text>',
  '<text x="52" y="240" text-anchor="end" font-size="12" fill="var(--muted)">三代同游</text>',
  '<line x1="60" y1="40" x2="60" y2="260" stroke="var(--muted)" stroke-width="1"/>',
  '<line x1="60" y1="260" x2="620" y2="260" stroke="var(--muted)" stroke-width="1"/>',
  '<line x1="60" y1="204" x2="620" y2="204" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<line x1="60" y1="148" x2="620" y2="148" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<line x1="60" y1="92" x2="620" y2="92" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<text x="52" y="260" text-anchor="end" font-size="12" fill="var(--muted)">0</text>',
  '<text x="52" y="204" text-anchor="end" font-size="12" fill="var(--muted)">20</text>',
  '<text x="52" y="148" text-anchor="end" font-size="12" fill="var(--muted)">40</text>',
  '<text x="52" y="92" text-anchor="end" font-size="12" fill="var(--muted)">60</text>',
  '<text x="52" y="36" text-anchor="end" font-size="12" fill="var(--muted)">80</text>',
  '<text x="20" y="150" text-anchor="middle" font-size="12" fill="var(--muted)" transform="rotate(-90 20 150)">出游结构指标（%）</text>',
  '<rect x="60" y="69.6" width="476" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 80%, var(--card))" data-x="家庭亲子客群" data-y="68%" data-series="占比"/>',
  '<rect x="60" y="93.1" width="417.2" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="5天以上长线订单" data-y="59.6%" data-series="占比"/>',
  '<rect x="60" y="164.8" width="238" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="三代同游" data-y="34%" data-series="占比"/>',
  '<text x="544" y="85.6" font-size="12" font-weight="500" fill="var(--text-strong)">68%</text>',
  '<text x="485.2" y="109.1" font-size="12" fill="var(--text-strong)">59.6%</text>',
  '<text x="306" y="180.8" font-size="12" fill="var(--text-strong)">34%</text>',
  '<text x="340" y="280" text-anchor="middle" font-size="12" fill="var(--muted)">占比（%）</text>',
  '</g>',
  '</svg>',
].join('\n');

/**
 * 几何重驱后的第二版（cv_7221c…，用户看到的那张）：左边距挪到 220，但柱的 y 仍按数值算，
 * 第 2、3 根柱仍叠 1.6px，类目标签在 y=59.5/114.5/224.5 与柱对不上，竖轴仍是 0–80 刻度。
 */
const REDRAW = [
  '<svg data-chart="bar" viewBox="0 0 680 320" width="100%" style="max-width:680px;display:block;margin:0 auto" role="img" aria-label="2026年春节长线与家庭出游结构" data-plot="220 40 620 260">',
  '<g style="font-family:var(--font-body)">',
  '<line x1="220" y1="40" x2="220" y2="260" stroke="var(--muted)" stroke-width="1" vector-effect="non-scaling-stroke"/>',
  '<line x1="220" y1="260" x2="620" y2="260" stroke="var(--muted)" stroke-width="1" vector-effect="non-scaling-stroke"/>',
  '<line x1="220" y1="205" x2="620" y2="205" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<line x1="220" y1="150" x2="620" y2="150" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<line x1="220" y1="95" x2="620" y2="95" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="4"/>',
  '<text x="212" y="260" text-anchor="end" font-size="12" fill="var(--muted)">0</text>',
  '<text x="212" y="205" text-anchor="end" font-size="12" fill="var(--muted)">20</text>',
  '<text x="212" y="150" text-anchor="end" font-size="12" fill="var(--muted)">40</text>',
  '<text x="212" y="95" text-anchor="end" font-size="12" fill="var(--muted)">60</text>',
  '<text x="212" y="40" text-anchor="end" font-size="12" fill="var(--muted)">80</text>',
  '<text x="20" y="150" text-anchor="middle" font-size="12" fill="var(--muted)" transform="rotate(-90 20 150)">出游结构指标（%）</text>',
  '<text x="100" y="59.5" text-anchor="start" font-size="12" fill="var(--muted)">家庭亲子客群</text>',
  '<text x="100" y="114.5" text-anchor="start" font-size="12" fill="var(--muted)">5天以上长线订单</text>',
  '<text x="100" y="224.5" text-anchor="start" font-size="12" fill="var(--muted)">三代同游</text>',
  '<rect x="220" y="68.8" width="320" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 80%, var(--card))" data-x="家庭亲子客群" data-y="68%" data-series="占比"/>',
  '<rect x="220" y="131.9" width="280.5" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="5天以上长线订单" data-y="59.6%" data-series="占比"/>',
  '<rect x="220" y="162.3" width="160" height="32" rx="4" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="三代同游" data-y="34%" data-series="占比"/>',
  '<text x="548" y="84.8" text-anchor="start" font-size="12" font-weight="500" fill="var(--text-strong)">68%</text>',
  '<text x="508.5" y="147.9" text-anchor="start" font-size="12" fill="var(--text-strong)">59.6%</text>',
  '<text x="388" y="178.3" text-anchor="start" font-size="12" fill="var(--text-strong)">34%</text>',
  '<text x="420" y="300" text-anchor="middle" font-size="12" fill="var(--muted)">占比（%）</text>',
  '</g>',
  '</svg>',
].join('\n');

type ParsedBar = { x: number; y: number; w: number; h: number; category: string };
const num = (tag: string, name: string): number => Number(new RegExp(`\\s${name}="([^"]+)"`).exec(tag)![1]);
const parseBars = (svg: string): ParsedBar[] => [...svg.matchAll(/<rect\b[^>]*data-x="([^"]+)"[^>]*>/g)].map(m => ({
  x: num(m[0], 'x'), y: num(m[0], 'y'), w: num(m[0], 'width'), h: num(m[0], 'height'), category: m[1],
}));
const textOf = (svg: string, content: string): string => {
  const match = [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].find(m => m[1] === content);
  expect(match, `text「${content}」`).toBeDefined();
  return match![0];
};
const textsMatching = (svg: string, re: RegExp): string[] =>
  [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].filter(m => re.test(m[1])).map(m => m[0]);

const expectWellFormed = (svg: string) => {
  const bars = parseBars(svg).sort((a, b) => a.y - b.y);
  expect(bars.map(bar => bar.category)).toEqual(['家庭亲子客群', '5天以上长线订单', '三代同游']);
  // 柱左边对齐、互不重叠、等距。
  expect(new Set(bars.map(bar => bar.x)).size).toBe(1);
  for (let i = 1; i < bars.length; i += 1) expect(bars[i].y).toBeGreaterThanOrEqual(bars[i - 1].y + bars[i - 1].h + 8);
  const centers = bars.map(bar => bar.y + bar.h / 2);
  expect(centers[2] - centers[1]).toBeCloseTo(centers[1] - centers[0], 1);
  // 宽度与数值成正比。
  expect(bars[0].w / 68).toBeCloseTo(bars[1].w / 59.6, 2);
  expect(bars[0].w / 68).toBeCloseTo(bars[2].w / 34, 2);
  // 类目标签右对齐在轴线左侧、与柱中心对齐、不出画布。
  for (const bar of bars) {
    const label = textOf(svg, bar.category);
    expect(label).toContain('text-anchor="end"');
    expect(label).toContain('dominant-baseline="central"');
    expect(num(label, 'x')).toBeCloseTo(bar.x - 8, 1);
    expect(num(label, 'y')).toBeCloseTo(bar.y + bar.h / 2, 1);
    const width = [...bar.category].reduce((s, c) => s + (/[0-9a-z]/i.test(c) ? 7.2 : 12), 0);
    expect(num(label, 'x') - width).toBeGreaterThan(20 + 6);
  }
  // 柱端数值标签跟在柱右端。
  for (const [bar, value] of bars.map((b, i) => [b, ['68%', '59.6%', '34%'][i]] as const)) {
    const label = textOf(svg, value);
    expect(num(label, 'x')).toBeCloseTo(bar.x + bar.w + 6, 1);
    expect(num(label, 'y')).toBeCloseTo(bar.y + bar.h / 2, 1);
  }
  // 数值刻度在 x 轴下方（最大 68 → 3 档 × 25，与常驻规范同一取法），竖轴旁不再有数字。
  const ticks = textsMatching(svg, /^\d+$/);
  expect(ticks.map(t => />(\d+)</.exec(t)![1])).toEqual(['0', '25', '50', '75']);
  for (const tick of ticks) {
    expect(tick).toContain('text-anchor="middle"');
    expect(num(tick, 'y')).toBeGreaterThan(260);
  }
  expect(num(ticks[0], 'x')).toBe(bars[0].x);
  // 横向网格（竖向柱状图写法）删掉，换成竖向网格。
  const grids = [...svg.matchAll(/<line\b[^>]*stroke-dasharray[^>]*>/g)].map(m => m[0]);
  expect(grids).toHaveLength(3);
  for (const grid of grids) expect(num(grid, 'x1')).toBe(num(grid, 'x2'));
  // 几何校验不再报严重问题。
  expect(validateSvgGeometry(svg).filter(issue => issue.severe)).toEqual([]);
};

describe('fixWidgetHorizontalBarLayout', () => {
  test('niceValueAxis 与常驻规范同一算法', () => {
    expect(niceValueAxis(68)).toEqual({ step: 25, count: 3 });
    expect(niceValueAxis(3.1)).toEqual({ step: 1, count: 4 });
    expect(niceValueAxis(50)).toEqual({ step: 10, count: 6 });
  });

  test('诊断包 4f3b8cc6 第一版：柱按数值编码 y、两根柱叠在一起 → 等分成带重排', () => {
    expect(validateSvgGeometry(FIRST_DRAFT).some(issue => issue.severe)).toBe(true);
    const result = fixWidgetHorizontalBarLayout(FIRST_DRAFT);
    expect(result.fixed).toBe(3);
    expectWellFormed(result.code);
  });

  test('诊断包 4f3b8cc6 重画版：标签与柱错位、第 2/3 根柱仍叠 → 重排，data-plot 同步', () => {
    const result = fixWidgetHorizontalBarLayout(REDRAW);
    expect(result.fixed).toBe(3);
    expectWellFormed(result.code);
    const plot = /data-plot="([^"]+)"/.exec(result.code)![1].split(' ').map(Number);
    expect(plot[0]).toBe(parseBars(result.code)[0].x);
    expect(plot[1]).toBe(40);
    expect(plot[3]).toBe(260);
  });

  test('重排结果再跑一遍不动（幂等）', () => {
    const once = fixWidgetHorizontalBarLayout(REDRAW).code;
    expect(fixWidgetHorizontalBarLayout(once)).toEqual({ code: once, fixed: 0 });
  });

  test('分组柱重排不碰横向条形图', () => {
    expect(fixWidgetGroupedBarLayout(FIRST_DRAFT).fixed).toBe(0);
  });

  test('排版正常的横向条形图原样返回', () => {
    const good = [
      '<svg data-chart="bar" viewBox="0 0 680 300">',
      '<line x1="160" y1="40" x2="160" y2="260" stroke="var(--muted)"/>',
      '<line x1="160" y1="260" x2="620" y2="260" stroke="var(--muted)"/>',
      '<text x="152" y="76.67" text-anchor="end" dominant-baseline="central">家庭亲子客群</text>',
      '<text x="152" y="150" text-anchor="end" dominant-baseline="central">长线订单</text>',
      '<text x="152" y="223.33" text-anchor="end" dominant-baseline="central">三代同游</text>',
      '<rect x="160" y="60.67" width="391" height="32" data-x="家庭亲子客群" data-y="68%"/>',
      '<rect x="160" y="134" width="342.7" height="32" data-x="长线订单" data-y="59.6%"/>',
      '<rect x="160" y="207.33" width="195.5" height="32" data-x="三代同游" data-y="34%"/>',
      '<text x="160" y="276" text-anchor="middle">0</text>',
      '<text x="620" y="276" text-anchor="middle">80</text>',
      '</svg>',
    ].join('');
    expect(fixWidgetHorizontalBarLayout(good)).toEqual({ code: good, fixed: 0 });
  });

  test('竖向柱状图原样返回', () => {
    const vertical = [
      '<svg data-chart="bar" viewBox="0 0 680 300">',
      '<line x1="60" y1="40" x2="60" y2="260"/><line x1="60" y1="260" x2="620" y2="260"/>',
      '<rect x="100" y="70" width="40" height="190" data-x="A" data-y="68"/>',
      '<rect x="200" y="93" width="40" height="167" data-x="B" data-y="59.6"/>',
      '<rect x="300" y="165" width="40" height="95" data-x="C" data-y="34"/>',
      '</svg>',
    ].join('');
    expect(fixWidgetHorizontalBarLayout(vertical)).toEqual({ code: vertical, fixed: 0 });
  });

  test('多系列（同一类目多根柱）、带 transform、非柱状图都不动', () => {
    const multi = FIRST_DRAFT.replace('data-x="三代同游"', 'data-x="家庭亲子客群"');
    expect(fixWidgetHorizontalBarLayout(multi).fixed).toBe(0);
    const transformed = FIRST_DRAFT.replace('<g style=', '<g transform="translate(10 0)" style=');
    expect(fixWidgetHorizontalBarLayout(transformed).fixed).toBe(0);
    const pie = FIRST_DRAFT.replace('data-chart="bar"', 'data-chart="pie"');
    expect(fixWidgetHorizontalBarLayout(pie).fixed).toBe(0);
  });
});
