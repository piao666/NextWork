import { describe, expect, test } from 'vitest';

import { findAxisScaleIssues } from './widgetAxisScale';
import { fixWidgetGroupedBarLayout } from './widgetGroupedBarLayout';

/**
 * 2026-11-27 诊断包 0ff7619e / 04df1110「各星期 A–E 数据柱状图」：7 天 × 5 系列分组柱，
 * 现场坐标原样搬过来（基线 360，每单位 3.2 / 2.8 px，x 轴标签中心步长 82.86）。
 */
const DAYS = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
const SERIES = ['A', 'B', 'C', 'D', 'E'];
const VALUES = [
  [10, 14, 19, 23, 45],
  [30, 39, 5, 19, 10],
  [24, 56, 34, 13, 54],
  [45, 32, 12, 89, 43],
  [63, 15, 53, 12, 33],
  [23, 43, 56, 32, 44],
  [45, 12, 32, 41, 61],
];
const STEP = 82.857;
const round2 = (v: number) => Math.round(v * 100) / 100;

type Layout = {
  /** 第 d 天第 s 个系列的柱左边 x。 */
  barX: (d: number, s: number) => number;
  barW: number;
  /** x 轴类目标签中心。 */
  labelX: (d: number) => number;
  pxPerUnit: number;
  root?: string;
  /** 标签的 text-anchor 写在外层 <g> 上（0ff7619e 写在 <g>，04df1110 也是）。 */
  peakLabel?: boolean;
};

const buildSvg = (layout: Layout): string => {
  const base = 360;
  const bars = VALUES.flatMap((row, d) => row.map((v, s) => {
    const h = round2(v * layout.pxPerUnit);
    return `<rect x="${round2(layout.barX(d, s))}" y="${round2(base - h)}" width="${layout.barW}" height="${h}" rx="4" `
      + `data-x="${DAYS[d]}" data-y="${v}" data-series="${SERIES[s]}" style="fill:var(--accent-fill);stroke:none"/>`;
  }));
  const peak = layout.barX(3, 3) + layout.barW / 2;
  return [
    `<svg data-chart="bar" viewBox="0 0 680 420" width="100%" ${layout.root ?? ''} xmlns="http://www.w3.org/2000/svg">`,
    '<g style="stroke:var(--muted);stroke-width:1"><line x1="60" y1="40" x2="60" y2="360"/><line x1="60" y1="360" x2="640" y2="360"/></g>',
    '<g style="font-size:12px;fill:var(--muted)" text-anchor="end">',
    ...[0, 20, 40, 60, 80, 100].map(v => `<text x="52" y="${round2(base - v * layout.pxPerUnit)}" dominant-baseline="central">${v}</text>`),
    '</g>',
    '<g>', ...bars, '</g>',
    layout.peakLabel === false ? '' : `<text x="${round2(peak)}" y="${round2(base - 89 * layout.pxPerUnit - 10)}" text-anchor="middle">89</text>`,
    '<g style="font-size:12px;fill:var(--muted)" text-anchor="middle">',
    ...DAYS.map((day, d) => `<text x="${round2(layout.labelX(d))}" y="376" dominant-baseline="central">${day}</text>`),
    '</g>',
    '<text x="350" y="400" text-anchor="middle">星期</text>',
    '</svg>',
  ].join('');
};

/** 0ff7619e：w=12、组内步长 20，组宽 92 > 组间距 82.86，第一根柱 x=46 伸到 y 轴左边。 */
const FIELD_0FF = buildSvg({
  barX: (d, s) => 46 + d * STEP + s * 20,
  barW: 12,
  labelX: d => 92 + d * STEP,
  pxPerUnit: 3.2,
});

/** 04df1110：w=11、组内步长 17，组间只剩 3.9px（比组内 6px 还窄），看不出分组。 */
const FIELD_04D = buildSvg({
  barX: (d, s) => 61.93 + d * STEP + s * 17,
  barW: 11,
  labelX: d => 101.43 + d * STEP,
  pxPerUnit: 2.8,
  root: 'data-plot="60 80 640 360"',
});

type ParsedBar = { x: number; w: number; day: string; series: string };
const parseBars = (svg: string): ParsedBar[] => [...svg.matchAll(/<rect\b[^>]*data-x="([^"]+)"[^>]*>/g)].map(m => ({
  x: Number(/\sx="([^"]+)"/.exec(m[0])![1]),
  w: Number(/\swidth="([^"]+)"/.exec(m[0])![1]),
  day: m[1],
  series: /data-series="([^"]+)"/.exec(m[0])![1],
}));

/** 修完的布局：同组不重叠、组间空隙 ≥ 组内空隙 2 倍、全部在 [60, 640] 内、系列顺序不变。 */
const expectHealthyLayout = (svg: string) => {
  const bars = parseBars(svg);
  expect(bars).toHaveLength(35);
  let intraGap = 0;
  const groups = DAYS.map(day => bars.filter(b => b.day === day).sort((a, b) => a.x - b.x));
  for (const group of groups) {
    expect(group.map(b => b.series)).toEqual(SERIES);
    for (let i = 1; i < group.length; i += 1) {
      const gap = group[i].x - (group[i - 1].x + group[i - 1].w);
      expect(gap).toBeGreaterThan(0);
      intraGap = Math.max(intraGap, gap);
    }
  }
  for (let d = 1; d < groups.length; d += 1) {
    const prev = groups[d - 1][4];
    expect(groups[d][0].x - (prev.x + prev.w)).toBeGreaterThanOrEqual(2 * intraGap);
  }
  expect(Math.min(...bars.map(b => b.x))).toBeGreaterThanOrEqual(60);
  expect(Math.max(...bars.map(b => b.x + b.w))).toBeLessThanOrEqual(640);
};

describe('fixWidgetGroupedBarLayout', () => {
  test('现场 0ff7619e：相邻两天互相压住 → 在绘图区内等分重排，35 根柱全改', () => {
    const { code, fixed } = fixWidgetGroupedBarLayout(FIELD_0FF);
    expect(fixed).toBe(35);
    expectHealthyLayout(code);
    // 现场 x 轴标签整体左偏（星期一 92，首组左缘落到 y 轴左边）：改按绘图区 60–640 七等分，
    // 星期一组中心 101.43，类目标签跟着挪过去。
    const monday = parseBars(code).filter(b => b.day === '星期一');
    const center = (Math.min(...monday.map(b => b.x)) + Math.max(...monday.map(b => b.x + b.w))) / 2;
    expect(center).toBeCloseTo(101.43, 1);
    expect(code).toContain('<text x="101.43" y="376" dominant-baseline="central">星期一</text>');
    expect(code).toContain('<text x="598.57" y="376" dominant-baseline="central">星期日</text>');
    // 柱高、data-y 不动。
    expect(code).toContain('y="75.2" width="');
    expect(code).toContain('height="284.8" rx="4" data-x="星期四" data-y="89" data-series="D"');
  });

  test('现场 0ff7619e：峰值标签跟着星期四 D 柱平移', () => {
    const { code } = fixWidgetGroupedBarLayout(FIELD_0FF);
    const d = parseBars(code).find(b => b.day === '星期四' && b.series === 'D')!;
    const labelX = Number(/<text x="([^"]+)"[^>]*>89<\/text>/.exec(code)![1]);
    expect(labelX).toBeCloseTo(d.x + d.w / 2, 1);
  });

  test('现场 04df1110：组间空隙比组内还窄 → 重排出分组', () => {
    const { code, fixed } = fixWidgetGroupedBarLayout(FIELD_04D);
    expect(fixed).toBe(35);
    expectHealthyLayout(code);
  });

  test('修完能核对柱顶（不再被误判成堆叠柱整张跳过），且比例尺无误', () => {
    const { code } = fixWidgetGroupedBarLayout(FIELD_0FF);
    expect(findAxisScaleIssues(code)).toEqual([]);
  });

  test('布局正常的分组柱原样返回', () => {
    const healthy = buildSvg({
      barX: (d, s) => 101.43 + d * STEP - 34 + s * 14,
      barW: 12,
      labelX: d => 101.43 + d * STEP,
      pxPerUnit: 3.2,
    });
    expect(fixWidgetGroupedBarLayout(healthy)).toEqual({ code: healthy, fixed: 0 });
  });

  test('单序列、堆叠柱、带 transform、不是柱状图都不动', () => {
    const single = '<svg data-chart="bar" viewBox="0 0 680 420"><line x1="60" y1="360" x2="640" y2="360"/>'
      + '<rect x="70" y="300" width="100" height="60" data-x="一" data-y="1" data-series="A"/>'
      + '<rect x="150" y="300" width="100" height="60" data-x="二" data-y="1" data-series="A"/></svg>';
    expect(fixWidgetGroupedBarLayout(single).fixed).toBe(0);

    const stacked = '<svg data-chart="bar" viewBox="0 0 680 420"><line x1="60" y1="360" x2="640" y2="360"/>'
      + '<rect x="100" y="300" width="40" height="60" data-x="一" data-y="1" data-series="A"/>'
      + '<rect x="100" y="260" width="40" height="40" data-x="一" data-y="1" data-series="B"/>'
      + '<rect x="130" y="300" width="40" height="60" data-x="二" data-y="1" data-series="A"/>'
      + '<rect x="130" y="260" width="40" height="40" data-x="二" data-y="1" data-series="B"/></svg>';
    expect(fixWidgetGroupedBarLayout(stacked).fixed).toBe(0);

    const transformed = FIELD_0FF.replace('<g>', '<g transform="translate(10 0)">');
    expect(fixWidgetGroupedBarLayout(transformed).fixed).toBe(0);

    const line = FIELD_0FF.replace('data-chart="bar"', 'data-chart="line"');
    expect(fixWidgetGroupedBarLayout(line).fixed).toBe(0);
  });

  // 2026-12-01 春节旅游「日均热度仍高于2025年」：左块日均出游（0–8000）、右块日均花费（0–1000）并排，
  // 类目都是 2025年 / 2026年。之前按 data-x 把两块的柱凑成一组，四根柱全挤进左块，右块只剩空轴。
  const SMALL_MULTIPLES = '<svg data-chart="bar" viewBox="0 0 680 300">'
    + '<line x1="60" y1="20" x2="60" y2="240"/><line x1="60" y1="240" x2="300" y2="240"/>'
    + '<line x1="380" y1="20" x2="380" y2="240"/><line x1="380" y1="240" x2="620" y2="240"/>'
    + '<rect x="100" y="68" width="60" height="172" data-x="2025年" data-y="6262.5" data-series="日均出游"/>'
    + '<rect x="200" y="58" width="60" height="182" data-x="2026年" data-y="6622.2" data-series="日均出游"/>'
    + '<rect x="420" y="54" width="60" height="186" data-x="2025年" data-y="846.3" data-series="日均花费"/>'
    + '<rect x="520" y="44" width="60" height="196" data-x="2026年" data-y="892.8" data-series="日均花费"/>'
    + '<text x="130" y="258" text-anchor="middle">2025年</text><text x="230" y="258" text-anchor="middle">2026年</text>'
    + '<text x="450" y="258" text-anchor="middle">2025年</text><text x="550" y="258" text-anchor="middle">2026年</text>'
    + '</svg>';

  test('并排两块小图（各自 y 轴、各自类目标签）不当分组柱重排', () => {
    expect(fixWidgetGroupedBarLayout(SMALL_MULTIPLES)).toEqual({ code: SMALL_MULTIPLES, fixed: 0 });
  });

  test('并排小图只写一份类目标签时，靠夹在中间的 y 轴认出来', () => {
    const oneLabelRow = SMALL_MULTIPLES
      .replace('<text x="450" y="258" text-anchor="middle">2025年</text>', '')
      .replace('<text x="550" y="258" text-anchor="middle">2026年</text>', '');
    expect(fixWidgetGroupedBarLayout(oneLabelRow).fixed).toBe(0);
  });
});

describe('findAxisScaleIssues 堆叠判定', () => {
  test('不同类目的柱横向重叠不算堆叠：照常核对柱顶', () => {
    // 写明绘图区，y 轴刻度列（x=52）才不会被伸到轴左边的首根柱（x=46）挡掉。
    const field = FIELD_0FF.replace('data-chart="bar"', 'data-chart="bar" data-plot="60 40 640 360"');
    // 0ff7619e 原图柱高本身正确：不误报。
    expect(findAxisScaleIssues(field)).toEqual([]);
    // 把星期四 D 柱顶改错，应能报出来（原先被当堆叠柱跳过，报不出）。
    const wrong = field.replace('y="75.2" width="12" height="284.8"', 'y="175.2" width="12" height="184.8"');
    expect(findAxisScaleIssues(wrong).some(issue => issue.kind === 'data-point-off-axis')).toBe(true);
  });
});
