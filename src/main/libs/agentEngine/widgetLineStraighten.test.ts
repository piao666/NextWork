import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { fixWidgetChartColors } from './widgetChartColorFix';
import { briefRequestsSmoothLine, parsePathVertices, straightenWidgetDataLines } from './widgetLineStraighten';

/** 2026-11-25 诊断包 b145af0f 最终版的数据点（1-12 月转化率）。 */
const POINTS: Array<[string, string, number, number]> = [
  ['1月', '3.1%', 78, 254], ['2月', '3.2%', 129, 240], ['3月', '3.4%', 180, 211], ['4月', '3.3%', 231, 225],
  ['5月', '3.8%', 282, 153], ['6月', '4.0%', 333, 124], ['7月', '3.9%', 384, 139], ['8月', '4.2%', 435, 96],
  ['9月', '4.1%', 486, 110], ['10月', '4.5%', 537, 53], ['11月', '4.4%', 581, 67], ['12月', '4.7%', 617, 45],
];

/** 现场出图模型画的三次贝塞尔：只经过奇数月与 12 月，11 月段终点 x=588 对不上圆点 581。 */
const FIELD_CURVE = 'M78,254 C103,247 154,218 180,211 C206,204 257,232 282,153 C307,74 358,110 384,139 '
  + 'C410,168 461,82 486,110 C511,138 562,39 588,67 C601,81 614,52 617,45';

const circles = (series = '') => POINTS.map(([m, v, x, y]) =>
  `<circle cx="${x}" cy="${y}" r="3" data-x="${m}" data-y="${v}"${series ? ` data-series="${series}"` : ''}/>`).join('\n');

const lineSvg = (line: string, extra = '') => [
  '<svg viewBox="0 0 680 400" xmlns="http://www.w3.org/2000/svg" data-chart="line" data-plot="60 40 640 340">',
  '<defs><marker id="arrow" viewBox="0 0 10 10"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker></defs>',
  '<g style="fill:none;stroke:var(--muted);stroke-width:1"><line x1="60" y1="40" x2="60" y2="340"/><line x1="60" y1="340" x2="640" y2="340"/></g>',
  extra,
  line,
  `<g style="fill:var(--accent-fill)">\n${circles()}\n</g>`,
  '</svg>',
].join('\n');

const dataLineD = (code: string): string | null =>
  /<path d="(M78[^"]*)"/.exec(code)?.[1] ?? null;

const STRAIGHT = `M${POINTS.map(([, , x, y]) => `${x},${y}`).join(' L')}`;

describe('parsePathVertices', () => {
  test('绝对 / 相对 / H / V / 曲线命令取各段终点', () => {
    expect(parsePathVertices('M10,10 l5,5 H40 v-10 C1,1 2,2 50,50 Z')).toEqual({
      vertices: [{ x: 10, y: 10 }, { x: 15, y: 15 }, { x: 40, y: 15 }, { x: 40, y: 5 }, { x: 50, y: 50 }],
      closed: true,
      hasCurve: true,
    });
    expect(parsePathVertices('M0 0 10 10 20 0')?.vertices).toHaveLength(3);
    expect(parsePathVertices('garbage')).toBeNull();
  });
});

describe('straightenWidgetDataLines', () => {
  test('现场：贝塞尔曲线只经过一半数据点 → 按圆心改成 12 点直线折线', () => {
    const { code, fixed } = straightenWidgetDataLines(lineSvg(`<path d="${FIELD_CURVE}" fill="none" stroke="var(--accent-fill)" stroke-width="1.5"/>`));
    expect(fixed).toBe(1);
    expect(dataLineD(code)).toBe(STRAIGHT);
    // 其余属性、箭头 marker 不动。
    expect(code).toContain('stroke="var(--accent-fill)" stroke-width="1.5"');
    expect(code).toContain('<path d="M0,0 L10,5 L0,10 z"');
  });

  test('组合图：改直后改色能认出折线（改色按顶点与数据点重合识别，曲线认不出）', () => {
    const bars = '<rect x="70" y="300" width="16" height="40" data-x="1月" data-y="10" data-series="柱"/>';
    const curved = lineSvg(`<path d="${FIELD_CURVE}" fill="none" stroke="#ff0000" stroke-width="1.5"/>`, bars)
      .replace('data-chart="line"', 'data-chart="bar"');
    expect(fixWidgetChartColors(curved).code).toContain('stroke="#ff0000"');
    const recolored = fixWidgetChartColors(straightenWidgetDataLines(curved).code).code;
    expect(recolored).not.toContain('stroke="#ff0000"');
  });

  test('只画了圆点、没有数据线（现场第 1、2 版）→ 补一条直线，画在圆点之前', () => {
    const { code, fixed } = straightenWidgetDataLines(lineSvg(''));
    expect(fixed).toBe(1);
    expect(dataLineD(code)).toBe(STRAIGHT);
    expect(code).toContain('stroke="var(--accent-fill)"');
    expect(code.indexOf('data-nw-line')).toBeLessThan(code.indexOf('<circle'));
  });

  test('补线插在可见圆点之前（模型先画无 data-x 的可见点、再叠 data-x 热区圆）', () => {
    const svg = lineSvg('').replace('<g style="fill:var(--accent-fill)">',
      `<g style="fill:var(--ok)">${POINTS.map(([, , x, y]) => `<circle cx="${x}" cy="${y}" r="3"/>`).join('')}</g>`
      + '<g style="fill:transparent">');
    const { code } = straightenWidgetDataLines(svg);
    expect(code.indexOf('data-nw-line')).toBeLessThan(code.indexOf('<circle'));
  });

  test('顶点逐点落在数据点上的直线折线原样返回（path 与 polyline）', () => {
    expect(straightenWidgetDataLines(lineSvg(`<path d="${STRAIGHT}" fill="none"/>`)).fixed).toBe(0);
    const poly = `<polyline points="${POINTS.map(([, , x, y]) => `${x},${y}`).join(' ')}" style="fill:none"/>`;
    expect(straightenWidgetDataLines(lineSvg(poly)).fixed).toBe(0);
  });

  test('直线但漏掉中间点 / 顶点偏离圆心 → 改写', () => {
    const skipping = `M${POINTS.filter((_, i) => i % 2 === 0 || i === POINTS.length - 1).map(([, , x, y]) => `${x},${y}`).join(' L')}`;
    expect(dataLineD(straightenWidgetDataLines(lineSvg(`<path d="${skipping}" fill="none"/>`)).code)).toBe(STRAIGHT);
    const poly = `<polyline points="${POINTS.map(([, , x, y], i) => `${x},${i === 5 ? y + 20 : y}`).join(' ')}" style="fill:none"/>`;
    const { code } = straightenWidgetDataLines(lineSvg(poly));
    expect(code).toContain(`points="${POINTS.map(([, , x, y]) => `${x},${y}`).join(' ')}"`);
  });

  test('说明书要平滑：经过每个点的曲线保留，没经过每个点的照样改直', () => {
    const through = `M${POINTS[0][2]},${POINTS[0][3]} ${POINTS.slice(1).map(([, , x, y]) => `S${x - 10},${y} ${x},${y}`).join(' ')}`;
    expect(straightenWidgetDataLines(lineSvg(`<path d="${through}" fill="none"/>`), true).fixed).toBe(0);
    expect(straightenWidgetDataLines(lineSvg(`<path d="${through}" fill="none"/>`), false).fixed).toBe(1);
    expect(straightenWidgetDataLines(lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>`), true).fixed).toBe(1);
  });

  test('折线下方的曲线面积一并改直，底边保持原基线', () => {
    const area = `<path d="${FIELD_CURVE} L617,340 L78,340 Z" style="fill:color-mix(in srgb, var(--accent-fill) 12%, var(--card))"/>`;
    const { code, fixed } = straightenWidgetDataLines(lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>`, area));
    expect(fixed).toBe(2);
    expect(code).toContain(`d="${STRAIGHT} L617,340 L78,340 Z"`);
  });

  test('改直后的现场图不再有数据线穿字 / 偏轴之外的新 severe 问题', () => {
    const before = validateSvgGeometry(lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>`)).filter(i => i.severe).length;
    const after = validateSvgGeometry(straightenWidgetDataLines(lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>`)).code)
      .filter(i => i.severe).length;
    expect(after).toBeLessThanOrEqual(before);
  });

  test('多折线：各系列按首末点认自己的线，互不串', () => {
    const b = POINTS.map(([m, v, x, y]) => [m, v, x, y + 30] as const);
    const bCircles = b.map(([m, v, x, y]) => `<circle cx="${x}" cy="${y}" r="3" data-x="${m}" data-y="${v}" data-series="B"/>`).join('');
    const bLine = `<path d="M${b.map(([, , x, y]) => `${x},${y}`).join(' L')}" fill="none"/>`;
    const svg = lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>${bLine}`).replace(/data-y="([^"]+)"\/>/g, 'data-y="$1" data-series="A"/>')
      .replace('</svg>', `${bCircles}</svg>`);
    const { code, fixed } = straightenWidgetDataLines(svg);
    expect(fixed).toBe(1);
    expect(code).toContain(bLine);
    expect(dataLineD(code)).toBe(STRAIGHT);
  });

  test('多系列都没画线时不补（不知道各用什么颜色）；饼图、带 translate、带箭头连线不动', () => {
    const bCircles = POINTS.map(([m, v, x, y]) => `<circle cx="${x}" cy="${y + 30}" r="3" data-x="${m}" data-y="${v}" data-series="B"/>`).join('');
    const multi = lineSvg('').replace(/data-y="([^"]+)"\/>/g, 'data-y="$1" data-series="A"/>').replace('</svg>', `${bCircles}</svg>`);
    expect(straightenWidgetDataLines(multi).fixed).toBe(0);
    expect(straightenWidgetDataLines(lineSvg('').replace('data-chart="line"', 'data-chart="pie"')).fixed).toBe(0);
    expect(straightenWidgetDataLines(lineSvg('').replace('<g style="fill:var(--accent-fill)">', '<g transform="translate(10 0)">')).fixed).toBe(0);
    const arrow = `<path d="${FIELD_CURVE}" fill="none" marker-end="url(#arrow)"/>`;
    // 带箭头的曲线是连线不是数据线：不改它，但图里仍缺数据线 → 补一条。
    const { code } = straightenWidgetDataLines(lineSvg(arrow));
    expect(code).toContain(arrow);
  });

  test('柱线组合图（data-chart="bar"）里的折线系列同样改直，柱不受影响', () => {
    const bars = '<rect x="70" y="300" width="16" height="40" data-x="1月" data-y="10" data-series="柱"/>';
    const svg = lineSvg(`<path d="${FIELD_CURVE}" fill="none"/>`, bars).replace('data-chart="line"', 'data-chart="bar"');
    const { code } = straightenWidgetDataLines(svg);
    expect(dataLineD(code)).toBe(STRAIGHT);
    expect(code).toContain(bars);
  });
});

describe('briefRequestsSmoothLine', () => {
  test('说明书写了平滑 / 曲线才算', () => {
    expect(briefRequestsSmoothLine('图型：折线图\n- 用平滑折线连接')).toBe(true);
    expect(briefRequestsSmoothLine('图型：折线图')).toBe(false);
  });
});
