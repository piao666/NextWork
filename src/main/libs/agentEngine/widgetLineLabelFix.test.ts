import { describe, expect, test } from 'vitest';

import { CanvasDataLabelGeometry, CanvasLineLabelPolicy } from '../../../shared/canvas/constants';
import { validateSvgGeometry } from './canvasGeometryValidator';
import { dataPointLabelPlacements, fixWidgetLineLabels } from './widgetLineLabelFix';

const POINTS: Array<[string, string, number, number]> = [
  ['11/18', '6.0', 100, 276.67],
  ['11/19', '6.1', 177, 254.99],
  ['11/20', '6.2', 254, 233.34],
  ['11/21', '6.3', 331, 211.67],
  ['11/22', '6.4', 408, 190],
  ['11/23', '6.5', 485, 168.33],
  ['11/24', '6.6', 562, 146.67],
  ['11/25', '6.7', 639, 125],
];

/** 2026-11-25 测试包会话 906b8b47 出图模型的原始输出（节选）：只有末点写了「6.7」。 */
const sessionSvg = (extra = ''): string => [
  '<svg viewBox="0 0 680 380" xmlns="http://www.w3.org/2000/svg" data-chart="line" data-plot="60 60 640 320">',
  '<text x="20" y="190" text-anchor="middle" transform="rotate(-90 20 190)" style="font-size:12px">评分</text>',
  ...['5.8', '6.0', '6.2', '6.4', '6.6', '6.8', '7.0'].map((v, i) =>
    `<text x="52" y="${320 - i * 43.33}" text-anchor="end" dominant-baseline="central" style="font-size:12px">${v}</text>`),
  '<line x1="60" y1="60" x2="60" y2="320"/><line x1="60" y1="320" x2="640" y2="320"/>',
  ...POINTS.map(([d, , x]) => `<text x="${x}" y="336" text-anchor="middle" style="font-size:12px">${d}</text>`),
  `<polyline points="${POINTS.map(([, , x, y]) => `${x},${y}`).join(' ')}" style="fill:none;stroke:var(--accent-fill)"/>`,
  ...POINTS.map(([d, v, x, y], i) =>
    `<circle cx="${x}" cy="${y}" r="${i === POINTS.length - 1 ? 4 : 3}" data-x="${d}" data-y="${v}"/>`),
  '<text x="639" y="115" text-anchor="middle" style="font-size:12px;font-weight:500">6.7</text>',
  extra,
  '</svg>',
].join('\n');

const labelsOf = (code: string): Array<{ x: number; y: number; anchor: string; text: string }> =>
  [...(/<g data-nw-line-labels="">([\s\S]*?)<\/g>/.exec(code)?.[1] ?? '')
    .matchAll(/<text x="([\d.-]+)" y="([\d.-]+)" text-anchor="(\w+)"[^>]*>([^<]*)<\/text>/g)]
    .map(m => ({ x: Number(m[1]), y: Number(m[2]), anchor: m[3], text: m[4] }));

describe('fixWidgetLineLabels', () => {
  test('现场图：给缺标签的 7 个点按公式补上，末点已有的「6.7」不重复', () => {
    const { code, fixed } = fixWidgetLineLabels(sessionSvg());
    expect(fixed).toBe(7);
    const labels = labelsOf(code);
    expect(labels.map(l => l.text)).toEqual(['6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6']);
    // 一路上升：每个点都写在左上方。
    const g = CanvasDataLabelGeometry;
    expect(labels[0]).toMatchObject({ x: 100 - g.SideGapPx, y: 276.67 - g.SideRisePx, anchor: 'end' });
    expect(code.match(/>6\.7</g)).toHaveLength(1);
    // 补出来的标签不引入任何几何问题。
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });

  test('首点数值与同高的 y 轴刻度相同时，不把刻度当成它的标签', () => {
    const { code } = fixWidgetLineLabels(sessionSvg());
    expect(labelsOf(code).some(l => l.text === '6.0')).toBe(true);
  });

  test('每个点都有标签时原样返回', () => {
    const own = POINTS.slice(0, -1)
      .map(([, v, x, y]) => `<text x="${x - 6}" y="${y - 8}" text-anchor="end" style="font-size:12px">${v}</text>`)
      .join('');
    const svg = sessionSvg(own);
    expect(fixWidgetLineLabels(svg)).toEqual({ code: svg, fixed: 0 });
  });

  test('首选位置被别的文字占住时换备选位置', () => {
    // 在 11/19 点左上方放一段别的文字。
    const blocker = '<text x="171" y="246.99" text-anchor="end" style="font-size:12px">备注</text>';
    const { code } = fixWidgetLineLabels(sessionSvg(blocker));
    const label = labelsOf(code).find(l => l.text === '6.1');
    expect(label).toBeDefined();
    expect(label!.anchor).not.toBe('end');
  });

  test('柱线组合图、多折线、非折线图、带平移分组的图都不动', () => {
    const combo = sessionSvg('<rect x="90" y="200" width="20" height="120" data-x="11/18" data-y="78元"/>');
    expect(fixWidgetLineLabels(combo).fixed).toBe(0);

    const multi = sessionSvg().replace(/data-x="11\/18"/, 'data-x="11/18" data-series="A"')
      .replace(/data-x="11\/19"/, 'data-x="11/19" data-series="B"');
    expect(fixWidgetLineLabels(multi).fixed).toBe(0);

    const bar = sessionSvg().replace('data-chart="line"', 'data-chart="bar"');
    expect(fixWidgetLineLabels(bar).fixed).toBe(0);

    const shifted = sessionSvg('<g transform="translate(10 0)"><text x="0" y="0">x</text></g>');
    expect(fixWidgetLineLabels(shifted).fixed).toBe(0);
  });

  test('点太密（相邻水平间距不足）时不补', () => {
    const dense = sessionSvg().replace(/cx="(\d+)"/g, (_, x) => `cx="${100 + (Number(x) - 100) / 4}"`);
    expect(fixWidgetLineLabels(dense).fixed).toBe(0);
  });

  // 2026-11-25 简洁度改版：点数超过阈值的折线按规范只标峰值 / 谷值 / 末点，程序不逐点补。
  test(`点数超过 ${CanvasLineLabelPolicy.MaxLabeledPoints} 个时不补（即使间距够）`, () => {
    const count = CanvasLineLabelPolicy.MaxLabeledPoints + 2;
    const gap = 540 / (count - 1);
    const pts = Array.from({ length: count }, (_, i) => [100 + i * gap, 280 - i * 10] as const);
    expect(gap).toBeGreaterThanOrEqual(28);
    const svg = [
      '<svg viewBox="0 0 680 380" xmlns="http://www.w3.org/2000/svg" data-chart="line" data-plot="60 60 640 320">',
      `<polyline points="${pts.map(([x, y]) => `${x},${y}`).join(' ')}" style="fill:none"/>`,
      ...pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="3" data-x="${i}时" data-y="${i * 100}"/>`),
      '</svg>',
    ].join('\n');
    expect(fixWidgetLineLabels(svg).fixed).toBe(0);
    // 阈值本身（≤ MaxLabeledPoints）仍然逐点补，保留 11-25 的验收口径。
    expect(fixWidgetLineLabels(sessionSvg()).fixed).toBe(7);
  });

  test('补的标签按 data-y 原文写（保留单位）并转义', () => {
    const svg = sessionSvg().replace('data-y="6.0"', 'data-y="6.0分&lt;"');
    const { code } = fixWidgetLineLabels(svg);
    expect(code).toContain('>6.0分&lt;</text>');
  });
});

/**
 * 2026-11-25 会话 80531fab「1-12 月转化率」最终版（节选，坐标原样）：根上没写 data-chart；
 * 4/7/9/11 月的标签被修复版「上移 23px」挪离了自己的点；12 个点全标了数值。
 */
const RATE: Array<[string, string, number, number]> = [
  ['1月', '3.1%', 60, 138.8], ['2月', '3.2%', 112.7, 133.6], ['3月', '3.4%', 165.5, 123.2], ['4月', '3.3%', 218.2, 128.4],
  ['5月', '3.8%', 270.9, 102.4], ['6月', '4.0%', 323.6, 92], ['7月', '3.9%', 376.4, 97.2], ['8月', '4.2%', 429.1, 81.6],
  ['9月', '4.1%', 481.8, 86.8], ['10月', '4.5%', 534.5, 66], ['11月', '4.4%', 587.3, 71.2], ['12月', '4.7%', 640, 55.6],
];
const RATE_LABELS: Array<[number, number, string, string]> = [
  [54, 130.8, 'end', '3.1%'], [106.7, 125.6, 'end', '3.2%'], [171.5, 115.2, 'start', '3.4%'], [212.2, 97, 'end', '3.3%'],
  [264.9, 94.4, 'end', '3.8%'], [329.6, 84, 'start', '4.0%'], [370.4, 66, 'end', '3.9%'], [435.1, 73.6, 'start', '4.2%'],
  [475.8, 56, 'end', '4.1%'], [540.5, 58, 'start', '4.5%'], [581.3, 40, 'end', '4.4%'],
];
const rateSvg = (points = RATE, labels = RATE_LABELS, root = '') => [
  `<svg width="100%" viewBox="0 0 680 360" role="img" xmlns="http://www.w3.org/2000/svg"${root}>`,
  '<g style="font-family:var(--font-body)">',
  '<g style="font-size:12px;fill:var(--muted)">',
  ...['0', '1', '2', '3', '4', '5'].map((v, i) => `<text x="52" y="${300 - i * 52}" text-anchor="end" dominant-baseline="central">${v}</text>`),
  '</g>',
  '<g style="stroke:var(--muted);stroke-width:1;fill:none"><line x1="60" y1="40" x2="60" y2="300"/><line x1="60" y1="300" x2="640" y2="300"/></g>',
  `<polyline points="${points.map(([, , x, y]) => `${x},${y}`).join(' ')}" style="fill:none;stroke:var(--accent-fill);stroke-width:1.5"/>`,
  '<g style="fill:var(--accent-fill)">',
  ...points.map(([m, v, x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === points.length - 1 ? 4 : 3}" data-x="${m}" data-y="${v}"/>`),
  '</g>',
  '<g style="font-size:12px;fill:var(--text-strong)">',
  ...labels.map(([x, y, a, t]) => `<text x="${x}" y="${y}" text-anchor="${a}">${t}</text>`),
  ...(points.length === RATE.length ? ['<text x="640" y="45.6" text-anchor="middle" style="font-weight:500">4.7%</text>'] : []),
  '</g>',
  '<g style="font-size:12px;fill:var(--muted)">',
  ...points.map(([m, , x]) => `<text x="${x}" y="316" text-anchor="middle">${m}</text>`),
  '</g>',
  '</g>',
  '</svg>',
].join('\n');

const textsOf = (code: string): Array<{ x: number; y: number; text: string }> =>
  [...code.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)]
    .map(m => ({ x: Number(m[1]), y: Number(m[2]), text: m[3] }));

describe('fixWidgetLineLabels：重排挪离数据点的标签（2026-11-25 会话 80531fab）', () => {
  test('现场 12 点图：只留峰值 / 谷值 / 末点标签，补 data-chart，校验不再有标签离点', () => {
    const svg = rateSvg();
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'data-label-detached')).toBe(true);
    const { code, fixed } = fixWidgetLineLabels(svg);
    expect(fixed).toBeGreaterThan(0);
    expect(code).toContain('<svg data-chart="line"');
    const values = textsOf(code).map(t => t.text).filter(t => t.endsWith('%'));
    // 最大值 = 末点 12 月 4.7%，最小值 1 月 3.1%。
    expect(values.sort()).toEqual(['3.1%', '4.7%']);
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });

  test('≤ 10 个点：挪远的标签按公式贴回自己的点（局部低点写正下方），不再叠字', () => {
    const points = RATE.slice(0, 10);
    const labels = RATE_LABELS.slice(0, 10);
    const svg = rateSvg(points, labels, ' data-chart="line"');
    const { code } = fixWidgetLineLabels(svg);
    const g = CanvasDataLabelGeometry;
    const placed = (text: string) => textsOf(code).filter(t => t.text === text);
    // 4 月 3.3% 是局部低点（比 3 月、5 月都低）→ 点正下方。
    expect(placed('3.3%')).toEqual([{ x: 218.2, y: round2(128.4 + g.BelowPx), text: '3.3%' }]);
    // 7 月 3.9%、9 月 4.1% 同理。
    expect(placed('3.9%')).toEqual([{ x: 376.4, y: round2(97.2 + g.BelowPx), text: '3.9%' }]);
    expect(placed('4.1%')).toEqual([{ x: 481.8, y: round2(86.8 + g.BelowPx), text: '4.1%' }]);
    // 原本就贴着点的标签不动。
    expect(placed('3.2%')).toEqual([{ x: 106.7, y: 125.6, text: '3.2%' }]);
    const severe = validateSvgGeometry(code).filter(issue => issue.severe);
    expect(severe).toEqual([]);
  });
});

const round2 = (value: number) => Math.round(value * 100) / 100;

describe('validateSvgGeometry：数据点标签', () => {
  test('标签离自己的点太远 → data-label-detached（severe），并给公式坐标', () => {
    const issues = validateSvgGeometry(rateSvg(RATE.slice(0, 10), RATE_LABELS.slice(0, 10), ' data-chart="line"'))
      .filter(issue => issue.kind === 'data-label-detached');
    expect(issues.map(issue => issue.description.match(/「([^」]+)」/)?.[1]).sort()).toEqual(['3.3%', '3.9%', '4.1%']);
    expect(issues[0].description).toContain('标签写在点正下方');
  });

  test('点标签互相叠字时建议贴回公式位置，不再建议「上移」', () => {
    // 4 月标签放在按「右侧上升」写的左上方，与 3 月右上标签叠字（模型现场第一版的形态）。
    const labels = RATE_LABELS.slice(0, 10).map(l => (l[3] === '3.3%' ? [212.2, 120.4, 'end', '3.3%'] as typeof l : l));
    const overlap = validateSvgGeometry(rateSvg(RATE.slice(0, 10), labels, ' data-chart="line"'))
      .find(issue => issue.kind === 'text-text-overlap' && issue.description.includes('3.3%'));
    expect(overlap?.description).toContain('标签写在点正下方');
    expect(overlap?.description).not.toMatch(/上移 \d+px/);
  });
});

describe('dataPointLabelPlacements', () => {
  const g = CanvasDataLabelGeometry;
  test('按走势给首选位置：上升左上、下降右上、峰值 / 末点正上、谷值正下', () => {
    const pts = [{ x: 0, y: 50 }, { x: 40, y: 30 }, { x: 80, y: 60 }, { x: 120, y: 40 }];
    expect(dataPointLabelPlacements(pts, 0)[0]).toEqual({ x: -g.SideGapPx, y: 50 - g.SideRisePx, anchor: 'end' });
    expect(dataPointLabelPlacements(pts, 1)[0]).toEqual({ x: 40, y: 30 - g.AbovePx, anchor: 'middle' });
    expect(dataPointLabelPlacements(pts, 2)[0]).toEqual({ x: 80, y: 60 + g.BelowPx, anchor: 'middle' });
    expect(dataPointLabelPlacements(pts, 3)[0]).toEqual({ x: 120, y: 40 - g.AbovePx, anchor: 'middle' });
    const falling = [{ x: 0, y: 30 }, { x: 40, y: 20 }, { x: 80, y: 40 }, { x: 120, y: 60 }];
    expect(dataPointLabelPlacements(falling, 2)[0]).toEqual({ x: 80 + g.SideGapPx, y: 40 - g.SideRisePx, anchor: 'start' });
  });
});
