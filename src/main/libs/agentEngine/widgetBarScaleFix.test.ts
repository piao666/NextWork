import { describe, expect, test } from 'vitest';

import { fixWidgetBarScale, parseDisplayNumber } from './widgetBarScaleFix';

type Bar = { x: number; y: number; h: number; label: string; value: string; labelY: number };

const buildSvg = (ticks: Array<[string, number]>, bars: Bar[]): string => [
  '<svg width="100%" viewBox="0 0 680 380" xmlns="http://www.w3.org/2000/svg" role="img" data-chart="bar" data-plot="60 40 640 320">',
  '<text x="340" y="24" text-anchor="middle">产品 2024 年四季度营收（亿元）</text>',
  '<line x1="60" y1="40" x2="60" y2="320"/>',
  '<line x1="60" y1="320" x2="640" y2="320"/>',
  ...ticks.map(([text, y]) => `<text x="52" y="${y}" text-anchor="end" dominant-baseline="central">${text}</text>`),
  '<text transform="rotate(-90 20 180)" x="20" y="180" text-anchor="middle">营收（亿元）</text>',
  ...bars.map(b => `<rect x="${b.x}" y="${b.y}" width="72" height="${b.h}" rx="4" data-x="${b.label}" data-y="${b.value}"/>`),
  ...bars.map(b => `<text x="${b.x + 36}" y="${b.labelY}" text-anchor="middle">${b.value}</text>`),
  ...bars.map(b => `<text x="${b.x + 36}" y="336" text-anchor="middle" dominant-baseline="central">${b.label}</text>`),
  '</svg>',
].join('');

/** 柱高按 200/3.5 = 57.14 px/亿 算（现场原值）。 */
const FIELD_BARS: Bar[] = [
  { x: 100, y: 251.4, h: 68.6, label: '第一季度', value: '1.2亿', labelY: 239 },
  { x: 240, y: 217.1, h: 102.9, label: '第二季度', value: '1.8亿', labelY: 205 },
  { x: 380, y: 182.9, h: 137.1, label: '第三季度', value: '2.4亿', labelY: 171 },
  { x: 520, y: 142.9, h: 177.1, label: '第四季度', value: '3.1亿', labelY: 131 },
];

/** 2026-11-24 测试包现场：五档等距，标签却是 3.5 / 2.8 / 2.1 / 1.4 / 0（底档跳 1.4）。 */
const FIELD_SVG = buildSvg([['3.5', 40], ['2.8', 110], ['2.1', 180], ['1.4', 250], ['0', 320]], FIELD_BARS);

/** 刻度正确（0–4，70 px/亿）。 */
const LINEAR_TICKS: Array<[string, number]> = [['4', 40], ['3', 110], ['2', 180], ['1', 250], ['0', 320]];

describe('parseDisplayNumber', () => {
  test('取带单位显示值里的数字，不做单位换算', () => {
    expect(parseDisplayNumber('1.2亿')).toBe(1.2);
    expect(parseDisplayNumber('12,000 元')).toBe(12000);
    expect(parseDisplayNumber('5.4%')).toBe(5.4);
    expect(parseDisplayNumber('无')).toBeNull();
  });
});

describe('fixWidgetBarScale', () => {
  test('现场：刻度标签不线性 + 柱高另一套比例尺 → 按整齐步长重写刻度、重算全部柱', () => {
    const result = fixWidgetBarScale(FIELD_SVG);
    // 4 根柱 + 4 个刻度标签（底档 0 不变）。
    expect(result.fixed).toBe(8);
    // 刻度位置（网格线）不动，标签改成 0 / 1 / 2 / 3 / 4。
    expect(result.code).toContain('<text x="52" y="40" text-anchor="end" dominant-baseline="central">4</text>');
    expect(result.code).toContain('<text x="52" y="110" text-anchor="end" dominant-baseline="central">3</text>');
    expect(result.code).toContain('<text x="52" y="250" text-anchor="end" dominant-baseline="central">1</text>');
    expect(result.code).toContain('<text x="52" y="320" text-anchor="end" dominant-baseline="central">0</text>');
    // 70 px/亿：1.2 → 84，3.1 → 217；底边仍在基线 320。
    expect(result.code).toContain('<rect x="100" y="236" width="72" height="84" rx="4" data-x="第一季度"');
    expect(result.code).toContain('<rect x="240" y="194" width="72" height="126"');
    expect(result.code).toContain('<rect x="380" y="152" width="72" height="168"');
    expect(result.code).toContain('<rect x="520" y="103" width="72" height="217"');
    // 柱顶标签与柱顶的相对距离不变（原 251.4 − 239 = 12.4）。
    expect(result.code).toContain('<text x="136" y="223.6" text-anchor="middle">1.2亿</text>');
    expect(result.code).toContain('<text x="556" y="91.1" text-anchor="middle">3.1亿</text>');
    // 标题、x 轴标签、旋转的单位都不动。
    expect(result.code).toContain('<text x="340" y="24" text-anchor="middle">');
    expect(result.code).toContain('<text x="136" y="336"');
    expect(result.code).toContain('rotate(-90 20 180)" x="20" y="180"');
  });

  test('校正结果再跑一次原样返回', () => {
    const fixed = fixWidgetBarScale(FIELD_SVG).code;
    expect(fixWidgetBarScale(fixed)).toEqual({ code: fixed, fixed: 0 });
  });

  test('刻度正确、柱高整体按错误比例尺算：只重算柱，不动刻度', () => {
    const result = fixWidgetBarScale(buildSvg(LINEAR_TICKS, FIELD_BARS));
    expect(result.fixed).toBe(4);
    expect(result.code).toContain('<rect x="520" y="103" width="72" height="217"');
    expect(result.code).toContain('dominant-baseline="central">4</text>');
  });

  test('刻度正确、多数柱正确、个别柱算错：只改错的那根', () => {
    const correct = fixWidgetBarScale(buildSvg(LINEAR_TICKS, FIELD_BARS)).code;
    const svg = correct.replace('<rect x="240" y="194" width="72" height="126"', '<rect x="240" y="220" width="72" height="100"');
    const result = fixWidgetBarScale(svg);
    expect(result.fixed).toBe(1);
    expect(result.code).toContain('<rect x="240" y="194" width="72" height="126"');
  });

  test('刻度正确、各柱偏差倍数不一致且多数错：判断不了原因，不动', () => {
    const bars = FIELD_BARS.map((b, i) => (i < 2 ? { ...b, y: 320 - 30 * (i + 1), h: 30 * (i + 1) } : b));
    expect(fixWidgetBarScale(buildSvg(LINEAR_TICKS, bars)).fixed).toBe(0);
  });

  test('刻度标签不线性、各柱彼此也不自洽：不动', () => {
    const svg = FIELD_SVG.replace('y="251.4" width="72" height="68.6"', 'y="290" width="72" height="30"');
    expect(fixWidgetBarScale(svg).fixed).toBe(0);
  });

  test('刻度标签不线性且位置也不等距：不动', () => {
    const svg = FIELD_SVG.replace('y="110" text-anchor="end" dominant-baseline="central">2.8', 'y="120" text-anchor="end" dominant-baseline="central">2.8');
    expect(fixWidgetBarScale(svg).fixed).toBe(0);
  });

  test('柱值超出刻度范围（单位不一致）：不动', () => {
    const svg = buildSvg(LINEAR_TICKS, FIELD_BARS).replace(/3\.1亿/g, '31000万');
    expect(fixWidgetBarScale(svg).fixed).toBe(0);
  });

  test('非柱状图、双轴图、带 transform 的分组：不动', () => {
    expect(fixWidgetBarScale(FIELD_SVG.replace('data-chart="bar"', 'data-chart="line"')).fixed).toBe(0);
    expect(fixWidgetBarScale(FIELD_SVG.replace('data-y="1.2亿"', 'data-y="1.2亿" data-axis="right"')).fixed).toBe(0);
    expect(fixWidgetBarScale(FIELD_SVG.replace('<line x1="60" y1="40"', '<g transform="translate(0 10)"></g><line x1="60" y1="40"')).fixed).toBe(0);
  });

  test('柱底不在同一基线（堆叠柱）：不动', () => {
    const svg = FIELD_SVG.replace('y="217.1" width="72" height="102.9"', 'y="150" width="72" height="102.9"');
    expect(fixWidgetBarScale(svg).fixed).toBe(0);
  });

  test('嵌在 HTML 里的 SVG 也能校正，外层原样保留', () => {
    const html = `<div class="card">${FIELD_SVG}</div>`;
    const result = fixWidgetBarScale(html);
    expect(result.fixed).toBe(8);
    expect(result.code.startsWith('<div class="card"><svg')).toBe(true);
    expect(result.code.endsWith('</svg></div>')).toBe(true);
  });
});
