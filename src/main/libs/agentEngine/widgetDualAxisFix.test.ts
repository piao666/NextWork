import { describe, expect, test } from 'vitest';

import { CanvasChartPalette,canvasMixColor } from '../../../shared/canvas/constants';
import { validateSvgGeometry } from './canvasGeometryValidator';
import { findAxisScaleIssues } from './widgetAxisScale';
import { fixWidgetChartColors } from './widgetChartColorFix';
import { fixWidgetDualAxisScale, fixWidgetLineAxisScale } from './widgetDualAxisFix';

/**
 * 2026-11-25 现场「1-4月客单价与订单量双轴图」两版原样（只去掉 title / desc / defs）。
 * 客单价 78/82/79/85 元（柱，右轴），订单量 120/118/132/150 万单（折线，左轴）。
 */

/** cv_2e92：网格 7 条（6 区间），左轴 160…100 写满，右轴 90…70 只占上面 5 条，柱画到底线。 */
const CV_2E92 = `<svg width="100%" viewBox="0 0 680 380" xmlns="http://www.w3.org/2000/svg" role="img" data-chart="bar" data-plot="60 40 600 240">
  <g style="font-family:var(--font-body)">
    <g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4;fill:none" vector-effect="non-scaling-stroke">
      <line x1="60" y1="40" x2="600" y2="40"/>
      <line x1="60" y1="73.3" x2="600" y2="73.3"/>
      <line x1="60" y1="106.7" x2="600" y2="106.7"/>
      <line x1="60" y1="140" x2="600" y2="140"/>
      <line x1="60" y1="173.3" x2="600" y2="173.3"/>
      <line x1="60" y1="206.7" x2="600" y2="206.7"/>
      <line x1="60" y1="240" x2="600" y2="240"/>
    </g>
    <g style="stroke:var(--muted);stroke-width:1;fill:none" vector-effect="non-scaling-stroke">
      <line x1="60" y1="40" x2="60" y2="240"/>
      <line x1="60" y1="240" x2="600" y2="240"/>
      <line x1="600" y1="40" x2="600" y2="240"/>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="end">
      <text x="52" y="44">160</text>
      <text x="52" y="77.3">150</text>
      <text x="52" y="110.7">140</text>
      <text x="52" y="144">130</text>
      <text x="52" y="177.3">120</text>
      <text x="52" y="210.7">110</text>
      <text x="52" y="244">100</text>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="start">
      <text x="608" y="44">90</text>
      <text x="608" y="77.3">85</text>
      <text x="608" y="110.7">80</text>
      <text x="608" y="144">75</text>
      <text x="608" y="177.3">70</text>
    </g>
    <g style="fill:var(--muted);font-size:12px">
      <text x="20" y="140" text-anchor="middle" transform="rotate(-90 20 140)">万单</text>
      <text x="630" y="140" text-anchor="middle" transform="rotate(90 630 140)">元</text>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="middle">
      <text x="125" y="262">1月</text>
      <text x="255" y="262">2月</text>
      <text x="385" y="262">3月</text>
      <text x="515" y="262">4月</text>
    </g>
    <g>
      <rect x="91" y="106.7" width="68" height="133.3" rx="5" data-x="1月" data-y="78元" data-series="客单价" data-axis="right" style="fill:var(--accent-fill);stroke:none"/>
      <rect x="221" y="80" width="68" height="160" rx="5" data-x="2月" data-y="82元" data-series="客单价" data-axis="right" style="fill:var(--accent-fill);stroke:none"/>
      <rect x="351" y="100" width="68" height="140" rx="5" data-x="3月" data-y="79元" data-series="客单价" data-axis="right" style="fill:var(--accent-fill);stroke:none"/>
      <rect x="481" y="60" width="68" height="180" rx="5" data-x="4月" data-y="85元" data-series="客单价" data-axis="right" style="fill:var(--accent-fill);stroke:none"/>
    </g>
    <polyline points="125,173.3 255,186.7 385,133.3 515,73.3" fill="none" stroke="var(--accent-fill)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
    <g fill="var(--accent-fill)">
      <circle cx="125" cy="173.3" r="3" data-x="1月" data-y="120万单" data-series="订单量"/>
      <circle cx="255" cy="186.7" r="3" data-x="2月" data-y="118万单" data-series="订单量"/>
      <circle cx="385" cy="133.3" r="3" data-x="3月" data-y="132万单" data-series="订单量"/>
      <circle cx="515" cy="73.3" r="4" data-x="4月" data-y="150万单" data-series="订单量"/>
    </g>
    <g style="fill:var(--text-strong);font-size:12px">
      <text x="119" y="165.3" text-anchor="end">120万单</text>
      <text x="249" y="178.7" text-anchor="end">118万单</text>
      <text x="379" y="125.3" text-anchor="end">132万单</text>
      <text x="515" y="63.3" text-anchor="middle" style="font-weight:500">150万单</text>
    </g>
    <g style="fill:var(--text-strong);font-size:12px">
      <text x="515" y="52" text-anchor="middle" style="font-weight:500">85元</text>
    </g>
    <g>
      <rect x="368" y="286" width="12" height="12" rx="2" style="fill:var(--accent-fill)"/>
      <text x="386" y="292" style="fill:var(--text);font-size:12px" dominant-baseline="central">柱：客单价（右轴 元）</text>
      <line x1="368" y1="310" x2="380" y2="310" stroke="var(--accent-fill)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
      <circle cx="374" cy="310" r="3" fill="var(--accent-fill)"/>
      <text x="386" y="310" style="fill:var(--text);font-size:12px" dominant-baseline="central">折线：订单量（左轴 万单）</text>
    </g>
  </g>
</svg>`;

/** cv_3644：网格 6 条（5 区间），右轴只占上面 5 条，左轴 7 档、最后一档落到 x 轴下方；根标 line。 */
const CV_3644 = `<svg width="100%" viewBox="0 0 680 360" xmlns="http://www.w3.org/2000/svg" role="img" data-chart="line" data-plot="60 40 640 300">
  <g style="font-family:var(--font-body)">
    <g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4;fill:none" vector-effect="non-scaling-stroke">
      <line x1="60" y1="40" x2="640" y2="40"/>
      <line x1="60" y1="92" x2="640" y2="92"/>
      <line x1="60" y1="144" x2="640" y2="144"/>
      <line x1="60" y1="196" x2="640" y2="196"/>
      <line x1="60" y1="248" x2="640" y2="248"/>
      <line x1="60" y1="300" x2="640" y2="300"/>
    </g>
    <g style="stroke:var(--muted);stroke-width:1;fill:none" vector-effect="non-scaling-stroke">
      <line x1="60" y1="40" x2="60" y2="300"/>
      <line x1="60" y1="300" x2="640" y2="300"/>
      <line x1="640" y1="40" x2="640" y2="300"/>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="end">
      <text x="52" y="44">160</text>
      <text x="52" y="96">150</text>
      <text x="52" y="148">140</text>
      <text x="52" y="200">130</text>
      <text x="52" y="252">120</text>
      <text x="52" y="304">110</text>
      <text x="52" y="352">100</text>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="start">
      <text x="648" y="44">90</text>
      <text x="648" y="96">85</text>
      <text x="648" y="148">80</text>
      <text x="648" y="200">75</text>
      <text x="648" y="252">70</text>
    </g>
    <g style="fill:var(--muted);font-size:12px" text-anchor="middle">
      <text x="132" y="322">1月</text>
      <text x="272" y="322">2月</text>
      <text x="412" y="322">3月</text>
      <text x="552" y="322">4月</text>
    </g>
    <g>
      <rect x="98" y="196" width="68" height="104" rx="5" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="1月" data-y="78元" data-series="客单价" data-axis="right"/>
      <rect x="238" y="161" width="68" height="139" rx="5" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="2月" data-y="82元" data-series="客单价" data-axis="right"/>
      <rect x="378" y="185" width="68" height="115" rx="5" fill="color-mix(in srgb, var(--accent-fill) 45%, var(--card))" data-x="3月" data-y="79元" data-series="客单价" data-axis="right"/>
      <rect x="518" y="144" width="68" height="156" rx="5" fill="color-mix(in srgb, var(--accent-fill) 80%, var(--card))" data-x="4月" data-y="85元" data-series="客单价" data-axis="right"/>
    </g>
    <polyline points="132,256 272,264 412,212 552,92" fill="none" stroke="var(--ok)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
    <g fill="var(--ok)">
      <circle cx="132" cy="256" r="3" data-x="1月" data-y="120万单" data-series="订单量"/>
      <circle cx="272" cy="264" r="3" data-x="2月" data-y="118万单" data-series="订单量"/>
      <circle cx="412" cy="212" r="3" data-x="3月" data-y="132万单" data-series="订单量"/>
      <circle cx="552" cy="92" r="4" data-x="4月" data-y="150万单" data-series="订单量"/>
    </g>
    <g style="fill:var(--text-strong);font-size:12px">
      <text x="138" y="248" text-anchor="start">120万单</text>
      <text x="278" y="282" text-anchor="middle">118万单</text>
      <text x="406" y="204" text-anchor="end">132万单</text>
      <text x="552" y="82" text-anchor="middle" style="font-weight:500">150万单</text>
    </g>
    <g style="fill:var(--text-strong);font-size:12px">
      <text x="132" y="188" text-anchor="middle">78元</text>
      <text x="272" y="153" text-anchor="middle">82元</text>
      <text x="412" y="177" text-anchor="middle">79元</text>
      <text x="552" y="136" text-anchor="middle" style="font-weight:500">85元</text>
    </g>
  </g>
</svg>`;

const ticksAt = (svg: string, x: number): string[] =>
  [...svg.matchAll(new RegExp(`<text x="${x}" y="[^"]*">([^<]*)</text>`, 'g'))].map(m => m[1]);

const numOf = (svg: string, selector: RegExp, name: string): number =>
  Number(new RegExp(`\\s${name}="([^"]*)"`).exec(selector.exec(svg)?.[0] ?? '')?.[1]);

describe('fixWidgetDualAxisScale', () => {
  test('cv_2e92：右轴补齐 65 / 60 两档，柱按右轴重算，点按左轴重算，偏轴问题清零', () => {
    expect(findAxisScaleIssues(CV_2E92).length).toBeGreaterThanOrEqual(5);
    const { code, fixed } = fixWidgetDualAxisScale(CV_2E92);
    expect(fixed).toBeGreaterThan(0);
    // 左轴本来就对：不动
    expect(ticksAt(code, 52)).toEqual(['160', '150', '140', '130', '120', '110', '100']);
    // 右轴沿用 90…70 的步长 5，补到底线
    expect(ticksAt(code, 608)).toEqual(['90', '85', '80', '75', '70', '65', '60']);
    // 右轴 60→y=240、90→y=40：78 元柱顶 = 240 - 18/30×200 = 120
    expect(numOf(code, /<rect[^>]*data-x="1月"[^>]*>/, 'y')).toBeCloseTo(120, 0);
    expect(numOf(code, /<rect[^>]*data-x="1月"[^>]*>/, 'height')).toBeCloseTo(120, 0);
    // 118 万单：240 - 18/60×200 = 180；折线顶点跟着改
    expect(numOf(code, /<circle[^>]*data-x="2月"[^>]*>/, 'cy')).toBeCloseTo(180, 0);
    expect(code).toContain('255,180');
    // 85 元柱顶标签跟着柱顶平移（原柱顶 60、新柱顶 73.3）
    expect(code).toMatch(/<text x="515" y="65.3"[^>]*>85元<\/text>/);
    expect(findAxisScaleIssues(code)).toEqual([]);
    expect(validateSvgGeometry(code).filter(issue => issue.kind === 'data-point-off-axis')).toEqual([]);
  });

  test('cv_3644：两侧都与网格对不齐 → 左轴补齐、x 轴下方的多余刻度删掉，右轴补到底线', () => {
    const { code } = fixWidgetDualAxisScale(CV_3644);
    // 左轴：160…110 六档已在网格上，等差 10，装得下 118–150 → 沿用；y=352 的 100 不在网格上，删掉
    expect(ticksAt(code, 52)).toEqual(['160', '150', '140', '130', '120', '110']);
    // 右轴：90…70 补一档 65
    expect(ticksAt(code, 648)).toEqual(['90', '85', '80', '75', '70', '65']);
    expect(findAxisScaleIssues(code)).toEqual([]);
    // 柱底仍在基线
    const y = numOf(code, /<rect[^>]*data-x="4月"[^>]*>/, 'y');
    const h = numOf(code, /<rect[^>]*data-x="4月"[^>]*>/, 'height');
    expect(y + h).toBeCloseTo(300, 0);
  });

  test('已经正确的双轴图：原样返回（幂等）', () => {
    const once = fixWidgetDualAxisScale(CV_2E92).code;
    expect(fixWidgetDualAxisScale(once)).toEqual({ code: once, fixed: 0 });
  });

  test('刻度不成等差：按档数取整齐步长重写', () => {
    const broken = CV_2E92.replace('<text x="608" y="77.3">85</text>', '<text x="608" y="77.3">86</text>');
    const { code } = fixWidgetDualAxisScale(broken);
    const right = ticksAt(code, 608).map(Number);
    expect(right).toHaveLength(7);
    const steps = right.slice(1).map((v, i) => right[i] - v);
    expect(new Set(steps).size).toBe(1);
    expect(Math.min(...right)).toBeLessThan(78); // 最小柱也有高度
    expect(Math.max(...right)).toBeGreaterThanOrEqual(85);
    expect(numOf(code, /<rect[^>]*data-x="1月"[^>]*>/, 'height')).toBeGreaterThan(20);
    expect(findAxisScaleIssues(code)).toEqual([]);
  });

  test('非双轴图、带 translate 的分组、网格不等距：不动', () => {
    const single = CV_2E92.replace(/ data-axis="right"/g, '');
    expect(fixWidgetDualAxisScale(single).fixed).toBe(0);
    const translated = CV_2E92.replace('<g style="font-family:var(--font-body)">', '<g transform="translate(10 0)">');
    expect(fixWidgetDualAxisScale(translated).fixed).toBe(0);
    const uneven = CV_2E92.replace('<line x1="60" y1="73.3" x2="600" y2="73.3"/>', '<line x1="60" y1="60" x2="600" y2="60"/>');
    expect(fixWidgetDualAxisScale(uneven).fixed).toBe(0);
  });
});

describe('fixWidgetChartColors 柱线组合图（2026-11-25 cv_2e92：柱与折线同为实色主色）', () => {
  const paintOf = (code: string, selector: RegExp, prop: 'fill' | 'stroke'): string | null => {
    const tag = selector.exec(code)?.[0] ?? '';
    return new RegExp(`${prop}:([^;"]+)`).exec(tag)?.[1]?.trim()
      ?? new RegExp(`\\s${prop}="([^"]*)"`).exec(tag)?.[1]
      ?? null;
  };
  const STRONG = canvasMixColor('--accent-fill', CanvasChartPalette.BarEmphasisMixPct);
  const SOFT = canvasMixColor('--accent-fill', CanvasChartPalette.BarBaseMixPct);

  test('单系列柱按 80% / 45% 主色，折线 / 数据点 / 折线图例改用 --ok', () => {
    const { code } = fixWidgetChartColors(CV_2E92);
    expect(paintOf(code, /<rect[^>]*data-x="4月"[^>]*>/, 'fill')).toBe(STRONG);
    expect(paintOf(code, /<rect[^>]*data-x="1月"[^>]*>/, 'fill')).toBe(SOFT);
    expect(paintOf(code, /<circle[^>]*data-x="2月"[^>]*>/, 'fill')).toBe('var(--ok)');
    expect(paintOf(code, /<polyline[^>]*>/, 'stroke')).toBe('var(--ok)');
    // 图例：柱色块浅色，折线短横线与圆点 --ok
    expect(paintOf(code, /<rect x="368"[^>]*>/, 'fill')).toBe(SOFT);
    expect(paintOf(code, /<line x1="368"[^>]*>/, 'stroke')).toBe('var(--ok)');
    expect(paintOf(code, /<circle cx="374"[^>]*>/, 'fill')).toBe('var(--ok)');
  });

  test('cv_3644 模型配色本来就对（根标 line 也按组合图处理）：颜色不变', () => {
    const { code } = fixWidgetChartColors(CV_3644);
    // 数据点原先从父级 <g fill="var(--ok)"> 继承，改色后写成显式 fill，颜色相同
    expect(paintOf(code, /<circle[^>]*data-x="1月"[^>]*>/, 'fill')).toBe('var(--ok)');
    expect(paintOf(code, /<polyline[^>]*>/, 'stroke')).toBe('var(--ok)');
    expect(paintOf(code, /<rect[^>]*data-x="4月"[^>]*>/, 'fill')).toBe(STRONG);
    expect(paintOf(code, /<rect[^>]*data-x="1月"[^>]*>/, 'fill')).toBe(SOFT);
  });

  test('多系列分组柱：仍按系列色序，折线接在柱系列之后', () => {
    const svg = `<svg data-chart="bar">
      <rect x="100" y="100" width="20" height="100" data-x="Q1" data-y="10" data-series="线上"/>
      <rect x="122" y="120" width="20" height="80" data-x="Q1" data-y="8" data-series="线下"/>
      <circle cx="111" cy="90" r="3" data-x="Q1" data-y="5%" data-series="增速" data-axis="right"/>
    </svg>`;
    const { code } = fixWidgetChartColors(svg);
    expect(paintOf(code, /<rect[^>]*data-series="线上"[^>]*>/, 'fill')).toBe('var(--accent-fill)');
    expect(paintOf(code, /<rect[^>]*data-series="线下"[^>]*>/, 'fill')).toBe('var(--ok)');
    expect(paintOf(code, /<circle[^>]*data-series="增速"[^>]*>/, 'fill')).toBe('var(--warn)');
  });
});

/**
 * 2026-11-26 诊断包 72900738「连续 8 天评分」两版原样（只保留网格、坐标轴、刻度、折线、点与标签）。
 * 评分 6.0…6.7。cv_407：刻度 5.8–6.6、点按 5.9–6.7 算；cv_938（模型修复版）：点按刻度算，
 * 第 8 天 cy=2.3 跑出绘图区，补了一个写在 y=24 的「6.8」。
 */
const SCORE_GRID = `<g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4">
    <line x1="60" y1="340" x2="640" y2="340"/>
    <line x1="60" y1="265" x2="640" y2="265"/>
    <line x1="60" y1="190" x2="640" y2="190"/>
    <line x1="60" y1="115" x2="640" y2="115"/>
    <line x1="60" y1="40" x2="640" y2="40"/>
  </g>
  <g style="stroke:var(--muted);stroke-width:1">
    <line x1="60" y1="40" x2="60" y2="340"/>
    <line x1="60" y1="340" x2="640" y2="340"/>
  </g>
  <text transform="rotate(-90 20 190)" x="20" y="190" text-anchor="middle" style="fill:var(--muted);font-size:12px">评分</text>`;
const SCORE_X = [96, 174, 252, 330, 408, 486, 564];
const scoreChart = (ticks: string, ys: number[], lastX: number, lastLabelY: number) => {
  const xs = [...SCORE_X, lastX];
  const values = ['6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6', '6.7'];
  return `<svg data-chart="line" data-plot="60 40 640 340" width="100%" viewBox="0 0 680 400">
  ${SCORE_GRID}
  <g style="fill:var(--muted);font-size:12px" text-anchor="end">${ticks}</g>
  <path d="M${xs.map((x, i) => `${x},${ys[i]}`).join(' L')}" style="fill:none;stroke:var(--accent-fill);stroke-width:1.5"/>
  <g style="fill:var(--accent-fill)">
${xs.map((x, i) => `    <circle cx="${x}" cy="${ys[i]}" r="${i === 7 ? 4 : 3}" data-x="第${i + 1}天" data-y="${values[i]}"/>`).join('\n')}
  </g>
  <g style="fill:var(--text-strong);font-size:12px">
${xs.slice(0, 7).map((x, i) => `    <text x="${x - 6}" y="${ys[i] - 8}" text-anchor="end">${values[i]}</text>`).join('\n')}
    <text x="${lastX}" y="${lastLabelY}" text-anchor="middle" style="font-weight:500">6.7</text>
  </g>
</svg>`;
};
const TICKS_58_66 = ['5.8', '6.0', '6.2', '6.4', '6.6'].map((v, i) => `<text x="52" y="${344 - i * 75}">${v}</text>`).join('');
const CV_407 = scoreChart(TICKS_58_66, [302.5, 265, 227.5, 190, 152.5, 115, 77.5, 58.75], 604, 48.75);
const CV_938 = scoreChart(`${TICKS_58_66}<text x="52" y="24">6.8</text>`, [264.8, 227.3, 189.8, 152.3, 114.8, 77.3, 39.8, 2.3], 638, 20);

describe('fixWidgetLineAxisScale（单轴折线图，诊断包 72900738）', () => {
  const cyOf = (code: string, day: number) => Number(new RegExp(`cy="([0-9.]+)" r="[0-9]" data-x="第${day}天"`).exec(code)?.[1]);
  const tickTexts = (code: string) => [...code.matchAll(/<text x="52" y="([\d.]+)">([^<]+)<\/text>/g)].map(m => [Number(m[1]), m[2]]);

  for (const [name, svg] of [['cv_407 首版：刻度没画够、点整体错一档', CV_407], ['cv_938 修复版：补错位置的 6.8、末点出绘图区', CV_938]] as const) {
    test(`${name} → 刻度 6.0–6.8 等距、点按比例尺、比例尺校验与几何校验零 severe`, () => {
      expect(findAxisScaleIssues(svg).length).toBeGreaterThan(0);
      const { code, fixed } = fixWidgetLineAxisScale(svg);
      expect(fixed).toBeGreaterThan(0);
      // 网格线位置不动，5 档刻度改写为 6.0 / 6.2 / … / 6.8，多余的刻度删掉。
      expect(tickTexts(code)).toEqual([[344, '6.0'], [269, '6.2'], [194, '6.4'], [119, '6.6'], [44, '6.8']]);
      // 0.2 = 75px：6.0 在底线 340，6.7 在 77.5。
      expect(cyOf(code, 1)).toBe(340);
      expect(cyOf(code, 8)).toBe(77.5);
      for (let day = 1; day <= 8; day += 1) expect(cyOf(code, day)).toBeCloseTo(340 - (day - 1) * 37.5, 1);
      // 折线顶点、点旁标签跟随。
      expect(code).toMatch(/<path d="M96,340 L174,302\.5 [^"]*,77\.5"/);
      expect(code).toContain('<text x="90" y="332" text-anchor="end">6.0</text>');
      expect(findAxisScaleIssues(code)).toEqual([]);
      expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
    });
  }

  test('比例尺本来就对的折线图（会话里的活跃用户图形态）：不动', () => {
    const ticks = ['5.8', '6.0', '6.2', '6.4', '6.6', '6.8'].map((v, i) => `<text x="52" y="${344 - i * 60}">${v}</text>`).join('');
    const svg = scoreChart(ticks, [6.0, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7].map(v => 339.8 - (v - 5.8) * 300), 638, 40)
      .replace(/<line x1="60" y1="(265|190|115)"[^>]*\/>/g, '');
    expect(findAxisScaleIssues(svg)).toEqual([]);
    expect(fixWidgetLineAxisScale(svg)).toEqual({ code: svg, fixed: 0 });
  });

  test('柱状图、双轴图、带 translate 的分组、没写 data-chart="line"：不动（归别的修正）', () => {
    expect(fixWidgetLineAxisScale(CV_407.replace('data-chart="line"', 'data-chart="bar"')).fixed).toBe(0);
    expect(fixWidgetLineAxisScale(CV_407.replace('data-y="6.0"', 'data-y="6.0" data-axis="right"')).fixed).toBe(0);
    expect(fixWidgetLineAxisScale(CV_407.replace('<g style="fill:var(--accent-fill)">', '<g transform="translate(0 4)">')).fixed).toBe(0);
    expect(fixWidgetLineAxisScale(CV_407.replace(' data-chart="line"', '')).fixed).toBe(0);
  });

  test('没有网格线（档位无从确定）：不动，交给校验与模型修复', () => {
    const svg = CV_407.replace(/<line x1="60" y1="(265|190|115)"[^>]*\/>/g, '').replace(/<line x1="60" y1="(340|40)" x2="640"[^>]*\/>/g, '');
    expect(fixWidgetLineAxisScale(svg).fixed).toBe(0);
  });

  test('整数数据不出小数刻度：100…166 万 → 整数步长', () => {
    const values = [100, 108, 115, 112, 126, 130, 128, 140, 145, 150, 158, 166];
    const ticks = ['80', '95', '110', '125', '140'].map((v, i) => `<text x="52" y="${344 - i * 75}">${v}</text>`).join('');
    const svg = `<svg data-chart="line" data-plot="60 40 640 340" viewBox="0 0 680 400">${SCORE_GRID}${ticks}`
      + values.map((v, i) => `<circle cx="${86 + i * 50}" cy="${339.8 - (v - 80) * 5}" r="3" data-x="${i + 1}月" data-y="${v}万"/>`).join('')
      + '</svg>';
    const { code, fixed } = fixWidgetLineAxisScale(svg);
    expect(fixed).toBeGreaterThan(0);
    expect(tickTexts(code).every(([, v]) => /^\d+$/.test(String(v)))).toBe(true);
    expect(findAxisScaleIssues(code)).toEqual([]);
  });
});
