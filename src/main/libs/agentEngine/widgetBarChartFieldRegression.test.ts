import { describe, expect, test } from 'vitest';

import { findBarAxisOverlapIssues } from './widgetBarAxisOverlap';
import { findAxisScaleIssues, isAxisScaleCheckable } from './widgetAxisScale';
import { fixWidgetBarScale } from './widgetBarScaleFix';
import { fixWidgetSingleAxisBarScale } from './widgetDualAxisFix';
import { fixWidgetPlotBounds } from './widgetPlotBoundsFix';
import { validateSvgGeometry } from './canvasGeometryValidator';

/**
 * 端到端：会话 d922c759（cv_737d528d）× 出图流水线中数据图修正的真实顺序
 * （fixWidgetPlotBounds → fixWidgetBarScale → fixWidgetSingleAxisBarScale）。
 *
 * 现场两处错：
 *   1. 首根强调柱 x=38–66 伸到 y 轴（60）左边，盖住刻度列（52）；
 *   2. 柱高与 data-y 不成比例：5 次的柱（105）比 4 次的（140）矮，四根 2 次的（210）与 6 次同高。
 */

const VALUES: Array<[string, string, number, number]> = [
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
  '</svg>',
].join('');

/** 与 widgetRenderService 中数据图修正同序。 */
const pipeline = (svg: string): string => {
  let code = fixWidgetPlotBounds(svg).code;
  code = fixWidgetBarScale(code).code;
  code = fixWidgetSingleAxisBarScale(code).code;
  return code;
};

const bars = (svg: string) => [...svg.matchAll(/<rect\b[^>]*data-x="([^"]+)"[^>]*>/g)].map(m => ({
  city: m[1],
  x: Number(/\sx="([^"]+)"/.exec(m[0])![1]),
  y: Number(/\sy="([^"]+)"/.exec(m[0])![1]),
  w: Number(/\swidth="([^"]+)"/.exec(m[0])![1]),
  h: Number(/\sheight="([^"]+)"/.exec(m[0])![1]),
  value: Number(/data-y="(\d+)/.exec(m[0])![1]),
}));

describe('d922c759 端到端', () => {
  test('原图：柱压刻度 + 柱高错，两个问题都要被看见', () => {
    const kinds = validateSvgGeometry(FIELD_SVG).map(issue => issue.kind);
    expect(kinds).toContain('data-bar-over-axis-label');
    expect(kinds).toContain('data-point-off-axis');
  });

  test('流水线跑完：柱都在绘图区内、柱高与数值成比例', () => {
    const code = pipeline(FIELD_SVG);
    const result = bars(code);
    expect(result).toHaveLength(12);
    for (const bar of result) {
      expect(bar.x).toBeGreaterThanOrEqual(60);
      expect(bar.x + bar.w).toBeLessThanOrEqual(640);
      expect(bar.y + bar.h).toBeCloseTo(BASE, 1);
    }
    // 轴 0–8、每档 35px：柱高 = 次数 × 35。
    for (const bar of result) expect(bar.h).toBeCloseTo(bar.value * 35, 1);
    // 单调：次数多的柱一定更高。
    expect(result[0].h).toBeGreaterThan(result[1].h);
    expect(result[1].h).toBeGreaterThan(result[2].h);
    expect(result[8].h).toBeCloseTo(result[11].h, 1);
  });

  test('流水线跑完：几何校验与比例尺校验都不再报问题', () => {
    const code = pipeline(FIELD_SVG);
    expect(findBarAxisOverlapIssues(code)).toEqual([]);
    expect(findAxisScaleIssues(code)).toEqual([]);
    expect(isAxisScaleCheckable(code)).toBe(true);
  });

  test('流水线幂等：再跑一遍不改动', () => {
    const code = pipeline(FIELD_SVG);
    expect(pipeline(code)).toBe(code);
  });

  test('柱顶数值标签跟着柱新位置走，不留在旧柱顶', () => {
    const code = pipeline(FIELD_SVG);
    const shanghai = bars(code).find(bar => bar.city === '上海')!;
    const center = shanghai.x + shanghai.w / 2;
    const labels = [...code.matchAll(/<text x="([\d.]+)" y="([\d.]+)">5<\/text>/g)]
      .map(m => ({ x: Number(m[1]), y: Number(m[2]) }));
    const label = labels.find(item => Math.abs(item.x - center) < 0.5);
    expect(label).toBeDefined();
    // 标签仍在柱顶上方、且随柱高变化留在新柱顶附近（不是旧坐标 y=207）。
    expect(label!.y).toBeLessThan(shanghai.y);
    expect(shanghai.y - label!.y).toBeCloseTo(8, 1);
  });
});
