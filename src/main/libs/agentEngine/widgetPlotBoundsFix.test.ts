import { describe, expect, test } from 'vitest';

import { findAxisScaleIssues } from './widgetAxisScale';
import { fixWidgetPlotBounds } from './widgetPlotBoundsFix';

/**
 * 2026-12-02 诊断包 d922c759「张杰演唱会到访城市次数 TOP 12」现场原图（cv_737d528d）：
 * 根上只写了 `data-chart="bar"`、漏写 `data-plot`；首根柱（北京，强调色）单独画在 `<g>` 外面，
 * x=38 排到了 y 轴（x=60）左边，把刻度列（x=52）整个盖住；后面 11 根柱按 x=88 + 50k 排开。
 * 柱高也不对：5 次的柱比 4 次的矮，2 次的四根与 6 次同高。
 */
const VALUES: Array<[string, string, number, number]> = [
  // [城市, data-y, x, 现场柱高]
  ['北京', '6次', 38, 210],
  ['上海', '5次', 88, 105],
  ['武汉', '4次', 138, 140],
  ['成都', '4次', 188, 140],
  ['深圳', '4次', 238, 140],
  ['南京', '3次', 288, 175],
  ['杭州', '3次', 338, 175],
  ['长沙', '3次', 388, 175],
  ['广州', '2次', 438, 210],
  ['西安', '2次', 488, 210],
  ['郑州', '2次', 538, 210],
  ['南宁', '2次', 588, 210],
];
const BASE = 320;
const BAR_W = 28;

const FIELD_SVG = [
  '<svg data-chart="bar" width="100%" viewBox="0 0 680 380" xmlns="http://www.w3.org/2000/svg" role="img">',
  '<g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4">',
  ...[40, 110, 180, 250].map(y => `<line x1="60" y1="${y}" x2="640" y2="${y}"/>`),
  '</g>',
  '<g style="stroke:var(--muted);stroke-width:1">',
  '<line x1="60" y1="40" x2="60" y2="320"/>',
  '<line x1="60" y1="320" x2="640" y2="320"/>',
  '</g>',
  '<g style="font-size:12px;fill:var(--muted);text-anchor:end">',
  ...[['0', 324], ['2', 254], ['4', 184], ['6', 114], ['8', 44]].map(([v, y]) => `<text x="52" y="${y}">${v}</text>`),
  '</g>',
  // 北京（强调柱，写在 <g> 外）
  `<rect x="38" y="${BASE - 210}" width="${BAR_W}" height="210" rx="4" data-x="北京" data-y="6次"/>`,
  '<g style="fill:var(--accent)">',
  ...VALUES.slice(1).map(([city, raw, x, h]) =>
    `<rect x="${x}" y="${BASE - h}" width="${BAR_W}" height="${h}" rx="4" data-x="${city}" data-y="${raw}"/>`),
  '</g>',
  '<g style="font-size:12px;fill:var(--text-strong);text-anchor:middle">',
  ...VALUES.map(([, raw, x, h]) => `<text x="${x + BAR_W / 2}" y="${BASE - h - 8}">${raw.replace('次', '')}</text>`),
  '</g>',
  '<g style="font-size:12px;fill:var(--muted);text-anchor:middle">',
  ...VALUES.map(([city, , x]) => `<text x="${x + BAR_W / 2}" y="340">${city}</text>`),
  '</g>',
  '<text x="350" y="360" style="font-size:12px;fill:var(--muted);text-anchor:middle">城市</text>',
  '</svg>',
].join('');

const barsOf = (svg: string) => [...svg.matchAll(/<rect\b[^>]*data-x="([^"]+)"[^>]*>/g)].map(m => ({
  city: m[1],
  x: Number(/\sx="([^"]+)"/.exec(m[0])![1]),
  y: Number(/\sy="([^"]+)"/.exec(m[0])![1]),
  w: Number(/\swidth="([^"]+)"/.exec(m[0])![1]),
  h: Number(/\sheight="([^"]+)"/.exec(m[0])![1]),
}));

describe('widgetPlotBounds：绘图区不再从最左侧的柱反推', () => {
  test('现场图漏写 data-plot：从轴线推出绘图区，柱高与刻度不符能被报出来', () => {
    // 原先「所有柱的最左 x（38）」被当成左边界，x=52 的刻度列整列被丢弃 → 0 条问题。
    const kinds = findAxisScaleIssues(FIELD_SVG).map(issue => issue.kind);
    expect(kinds).toContain('data-point-off-axis');
  });
});

describe('fixWidgetPlotBounds', () => {
  test('现场：首根柱伸到 y 轴左边 → 全部类目在绘图区内等分重排', () => {
    const result = fixWidgetPlotBounds(FIELD_SVG);
    expect(result.fixed).toBe(12);
    const bars = barsOf(result.code);
    expect(bars).toHaveLength(12);
    for (const bar of bars) {
      expect(bar.x).toBeGreaterThanOrEqual(60);
      expect(bar.x + bar.w).toBeLessThanOrEqual(640);
    }
    const steps = bars.slice(1).map((bar, i) => bar.x - bars[i].x);
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.5);
    // 横向重排不动柱宽与柱高，柱底仍在基线。
    expect(new Set(bars.map(bar => bar.w))).toEqual(new Set([BAR_W]));
    expect(bars.map(bar => bar.y + bar.h)).toEqual(new Array(12).fill(BASE));
    // 柱顶数值标签与 x 轴类目标签跟着柱中心平移。
    const beijing = bars[0];
    expect(result.code).toContain(`<text x="${beijing.x + BAR_W / 2}" y="340">北京</text>`);
    expect(result.code).toContain(`<text x="${beijing.x + BAR_W / 2}" y="${beijing.y - 8}">6</text>`);
  });

  test('漏写 data-plot 时补写到根上，供宿主悬浮与后续校正使用', () => {
    const result = fixWidgetPlotBounds(FIELD_SVG);
    expect(result.code).toContain('data-plot="60 40 640 320"');
  });

  test('柱都在绘图区内、根上也写了 data-plot：原样返回', () => {
    const healthy = FIELD_SVG.replace('data-chart="bar"', 'data-chart="bar" data-plot="60 40 640 320"')
      .replace('<rect x="38"', '<rect x="66"');
    expect(fixWidgetPlotBounds(healthy)).toEqual({ code: healthy, fixed: 0 });
  });

  test('多系列分组柱不归这里（交给 widgetGroupedBarLayout）', () => {
    const grouped = FIELD_SVG.replace('data-x="上海"', 'data-x="上海" data-series="A"');
    expect(fixWidgetPlotBounds(grouped).fixed).toBe(0);
  });

  test('横向条形图（柱左边对齐同一 x）不按竖向等分重排', () => {
    const horizontal = [
      '<svg data-chart="bar" data-plot="60 40 640 320" viewBox="0 0 680 380">',
      '<line x1="60" y1="40" x2="60" y2="320"/>',
      '<line x1="60" y1="320" x2="640" y2="320"/>',
      ...[0, 1, 2].map(i => `<rect x="60" y="${60 + i * 60}" width="${100 + i * 40}" height="24" data-x="项${i}" data-y="${10 + i}"/>`),
      '</svg>',
    ].join('');
    expect(fixWidgetPlotBounds(horizontal).fixed).toBe(0);
  });
});
