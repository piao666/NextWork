import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findAxisScaleIssues, isAxisScaleCheckable } from './widgetAxisScale';

/**
 * 2026-11-25 现场「1-4月客单价与订单量双轴图」：右轴 90…70 五档（4 个区间），左轴只写
 * 160/140/120/100 四档（3 个区间），网格按右轴画 5 条；折线按「100–160 占满绘图区」算点位，
 * 「120万单」横向对到左轴约 107。柱与右轴一致。
 *
 * 复刻：网格 y = 40 / 105 / 170 / 235 / 300（每档 65px，基线 300）。
 */
const GRID = [40, 105, 170, 235, 300];
const BASE = 300;

const tick = (x: number, anchor: string, gridY: number, value: string) =>
  `<text x="${x}" y="${gridY + 4}" text-anchor="${anchor}" font-size="12">${value}</text>`;

/** 右轴 70–90、每单位 13px；柱 = 客单价。 */
const barTop = (value: number) => BASE - (value - 70) * 13;
const BARS: Array<[string, number]> = [['1月', 78], ['2月', 82], ['3月', 79], ['4月', 85]];
const ORDERS: Array<[string, number]> = [['1月', 120], ['2月', 118], ['3月', 132], ['4月', 150]];
const xOf = (index: number) => 140 + index * 130;

const dualAxisSvg = (options: {
  leftTicks: Array<[number, string]>;
  pointY: (value: number) => number;
}) => {
  const bars = BARS.map(([label, value], i) => {
    const top = barTop(value);
    return `<rect x="${xOf(i) - 20}" y="${top}" width="40" height="${BASE - top}" rx="4" data-x="${label}" data-y="${value}元" data-series="客单价" data-axis="right"/>`;
  }).join('');
  const points = ORDERS.map(([label, value], i) =>
    `<circle cx="${xOf(i)}" cy="${options.pointY(value)}" r="3" data-x="${label}" data-y="${value}万单" data-series="订单量"/>`).join('');
  const path = `<path d="M${ORDERS.map(([, value], i) => `${xOf(i)},${options.pointY(value)}`).join(' L')}" fill="none"/>`;
  return '<svg viewBox="0 0 680 360" data-chart="bar" data-plot="60 40 620 300">'
    + GRID.map(y => `<line x1="60" y1="${y}" x2="620" y2="${y}" stroke="var(--border)" stroke-dasharray="4"/>`).join('')
    + options.leftTicks.map(([y, v]) => tick(52, 'end', y, v)).join('')
    + ['90', '85', '80', '75', '70'].map((v, i) => tick(628, 'start', GRID[i], v)).join('')
    + bars + path + points
    + BARS.map(([label], i) => `<text x="${xOf(i)}" y="320" text-anchor="middle">${label}</text>`).join('')
    + '<text x="560" y="24" font-size="12">柱状：客单价（元，右轴）</text>'
    + '</svg>';
};

/** 现场：左轴 4 档写在上面 4 条线上，折线按 100–160 占满绘图区。 */
const FIELD_SVG = dualAxisSvg({
  leftTicks: [[40, '160'], [105, '140'], [170, '120'], [235, '100']],
  pointY: value => BASE - (value - 100) * (260 / 60),
});

/** 正确：左轴 80–160 五档与网格一一对应，折线按 3.25 px/万单。 */
const CORRECT_SVG = dualAxisSvg({
  leftTicks: [[40, '160'], [105, '140'], [170, '120'], [235, '100'], [300, '80']],
  pointY: value => BASE - (value - 80) * 3.25,
});

describe('findAxisScaleIssues', () => {
  test('现场形态：双轴图折线点与左轴刻度不符 → data-point-off-axis（severe），给出应写的 cy', () => {
    const issues = findAxisScaleIssues(FIELD_SVG);
    expect(issues.length).toBeGreaterThanOrEqual(3);
    expect(issues.every(issue => issue.severe && issue.kind === 'data-point-off-axis')).toBe(true);
    const jan = issues.find(issue => issue.description.includes('「1月」'));
    expect(jan?.description).toContain('120万单');
    expect(jan?.description).toContain('左轴');
    // 左轴（只有 4 档）拟合 3.25 px/万单：120 → y = 170 - 0.2（默认基线中心修正）
    expect(jan?.description).toMatch(/cy 应为 169\.\d/);
    // 柱挂右轴、与右轴一致，不报
    expect(issues.some(issue => issue.description.includes('元"'))).toBe(false);
    expect(validateSvgGeometry(FIELD_SVG).some(issue => issue.kind === 'data-point-off-axis' && issue.severe)).toBe(true);
  });

  test('两轴刻度与点位同一套比例尺 → 零 issue', () => {
    expect(findAxisScaleIssues(CORRECT_SVG)).toEqual([]);
  });

  test('柱漏标 data-axis="right"：不当左轴错误打回（与右轴吻合 / 超出左轴范围都跳过）', () => {
    const unannotated = CORRECT_SVG.replace(/ data-axis="right"/g, '');
    expect(findAxisScaleIssues(unannotated)).toEqual([]);
  });

  test('同系列只在部分元素标了右轴，整个系列按右轴核对', () => {
    let first = true;
    const partial = CORRECT_SVG.replace(/ data-axis="right"/g, (m) => {
      if (first) { first = false; return m; }
      return '';
    });
    expect(findAxisScaleIssues(partial)).toEqual([]);
  });

  test('单轴柱状图：柱顶偏离刻度 → 报柱；比例尺正确 → 不报', () => {
    const barSvg = (top: number) => '<svg viewBox="0 0 680 360" data-chart="bar">'
      + ['4', '3', '2', '1', '0'].map((v, i) => tick(52, 'end', GRID[i], v)).join('')
      + `<rect x="100" y="${top}" width="40" height="${BASE - top}" data-x="Q1" data-y="3.1亿"/>`
      + `<rect x="200" y="${BASE - 2 * 65}" width="40" height="130" data-x="Q2" data-y="2亿"/>`
      + '</svg>';
    expect(findAxisScaleIssues(barSvg(BASE - 3.1 * 65))).toEqual([]);
    const issues = findAxisScaleIssues(barSvg(BASE - 3.1 * 57.14));
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('「Q1」');
    expect(issues[0].description).toContain('柱顶 y 应为');
  });

  test('单位不一致（轴是万、data-y 写亿）、饼图、带 translate 的分组、刻度不足 3 档：跳过', () => {
    const svg = (body: string, root = 'data-chart="line"') => `<svg viewBox="0 0 680 360" ${root}>`
      + ['40000', '30000', '20000', '10000', '0'].map((v, i) => tick(52, 'end', GRID[i], v)).join('')
      + body + '</svg>';
    expect(findAxisScaleIssues(svg('<circle cx="100" cy="200" r="3" data-x="A" data-y="3.1亿"/>'))).toEqual([]);
    expect(findAxisScaleIssues(svg('<circle cx="100" cy="200" r="3" data-x="A" data-y="31000"/>', 'data-chart="pie"'))).toEqual([]);
    expect(findAxisScaleIssues(svg('<g transform="translate(10 0)"><circle cx="100" cy="200" r="3" data-x="A" data-y="31000"/></g>'))).toEqual([]);
    expect(findAxisScaleIssues('<svg data-chart="line">' + tick(52, 'end', 40, '10') + tick(52, 'end', 300, '0')
      + '<circle cx="100" cy="200" r="3" data-x="A" data-y="9"/></svg>')).toEqual([]);
  });

  test('堆叠柱：上段柱顶是累计值，不按自身 data-y 核对', () => {
    const svg = '<svg viewBox="0 0 680 360" data-chart="bar">'
      + ['4', '3', '2', '1', '0'].map((v, i) => tick(52, 'end', GRID[i], v)).join('')
      + `<rect x="100" y="${BASE - 65}" width="40" height="65" data-x="Q1" data-y="1" data-series="A"/>`
      + `<rect x="100" y="${BASE - 3 * 65}" width="40" height="130" data-x="Q1" data-y="2" data-series="B"/>`
      + '</svg>';
    expect(findAxisScaleIssues(svg)).toEqual([]);
  });

  /**
   * 2026-11-25 诊断包 b145af0f（1-12 月转化率 3.1…4.7%）：y 轴只写 2.5–4.5，12 月 4.7% 被压在
   * 约 4.55 处。原先「有值超出刻度」一律当单位不一致整条跳过。
   */
  test('数据略超出刻度上限（轴没画够）→ data-out-of-axis-range（severe），其余点照常核对', () => {
    const rate = (ticks: string[], cy: (v: number) => number, values: number[]) => '<svg viewBox="0 0 680 400" data-chart="line" data-plot="60 40 640 340">'
      + ticks.map((v, i) => tick(52, 'end', 340 - i * 72, v)).join('')
      + values.map((v, i) => `<circle cx="${80 + i * 50}" cy="${cy(v)}" r="3" data-x="${i + 1}月" data-y="${v}%"/>`).join('')
      + '</svg>';
    const values = [3.1, 3.2, 3.4, 3.3, 3.8, 4.0, 3.9, 4.2, 4.1, 4.5, 4.4, 4.7];
    // 刻度 y + 4 写在网格上 → 拟合中心 ≈ 网格 y；每 0.5 = 72px。
    const yOf = (v: number) => 340 - (v - 2.5) * 144;
    const field = rate(['2.5', '3.0', '3.5', '4.0', '4.5'], v => (v > 4.5 ? 45 : yOf(v)), values);
    const issues = findAxisScaleIssues(field);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'data-out-of-axis-range', severe: true });
    expect(issues[0].description).toContain('「12月」4.7%');
    expect(issues[0].description).toContain('2.5–4.5');
    // 刻度画到 5.0 就不报。
    expect(findAxisScaleIssues(rate(['2.5', '3.0', '3.5', '4.0', '4.5', '5.0'], yOf, values))).toEqual([]);
  });

  /**
   * 2026-11-26 诊断包 72900738（连续 8 天评分 6.0…6.7）。首版 cv_407：刻度 5.8–6.6（每 0.2 = 75px），
   * 点按 5.9–6.7 算；修复版 cv_938：点改按刻度算，第 8 天 6.7 落到 cy=2.3（绘图区顶 40 之上），
   * 再补一个「6.8」刻度写在 y=24（按比例应在 y≈-35）。旧逻辑整列拟合失败、整侧跳过 → 0 issue。
   */
  describe('连续 8 天评分（诊断包 72900738）', () => {
    const SCORES = [6.0, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7];
    const scoreSvg = (ticks: Array<[number, string]>, cy: (v: number) => number) =>
      '<svg viewBox="0 0 680 400" data-chart="line" data-plot="60 40 640 340">'
      + '<g style="fill:var(--muted);font-size:12px" text-anchor="end">'
      + ticks.map(([y, v]) => `<text x="52" y="${y}">${v}</text>`).join('')
      + '</g>'
      + SCORES.map((v, i) => `<circle cx="${96 + i * 78}" cy="${cy(v)}" r="3" data-x="第${i + 1}天" data-y="${v.toFixed(1)}"/>`).join('')
      + '</svg>';
    const BASE_TICKS: Array<[number, string]> = [[344, '5.8'], [269, '6.0'], [194, '6.2'], [119, '6.4'], [44, '6.6']];
    /** 按 5.8–6.6 刻度的真实比例尺（字形中心 = y − 4.2）。 */
    const onScale = (v: number) => Math.round((339.8 - (v - 5.8) * 375) * 10) / 10;

    test('修复版 cv_938：补错位置的 6.8 刻度 → 报刻度写错、超出范围、点跑出绘图区', () => {
      const svg = scoreSvg([...BASE_TICKS, [24, '6.8']], onScale);
      const issues = findAxisScaleIssues(svg);
      const kinds = issues.map(issue => issue.kind);
      expect(kinds).toContain('axis-tick-misplaced');
      expect(kinds).toContain('data-out-of-axis-range');
      expect(kinds).toContain('data-outside-plot');
      expect(issues.every(issue => issue.severe)).toBe(true);
      const tick = issues.find(issue => issue.kind === 'axis-tick-misplaced');
      expect(tick?.description).toContain('「6.8」写在 y=24');
      expect(tick?.description).toContain('绘图区之外');
      expect(issues.find(issue => issue.kind === 'data-outside-plot')?.description).toContain('「第8天」');
      expect(isAxisScaleCheckable(svg)).toBe(true);
    });

    test('首版 cv_407：要重选刻度时，偏轴提示不再给旧比例尺坐标', () => {
      const issues = findAxisScaleIssues(scoreSvg(BASE_TICKS, v => onScale(v - 0.1)));
      expect(issues[0].kind).toBe('data-out-of-axis-range');
      const offAxis = issues.filter(issue => issue.kind === 'data-point-off-axis');
      expect(offAxis.length).toBeGreaterThan(0);
      expect(offAxis.every(issue => !/cy 应为/.test(issue.description))).toBe(true);
      expect(offAxis[0].description).toContain('不要沿用当前刻度下的坐标');
    });

    test('正确画法：刻度 5.8–6.8 等距、点按比例尺 → 零 issue', () => {
      const ticks: Array<[number, string]> = [[344, '5.8'], [284, '6.0'], [224, '6.2'], [164, '6.4'], [104, '6.6'], [44, '6.8']];
      expect(findAxisScaleIssues(scoreSvg(ticks, v => Math.round((339.8 - (v - 5.8) * 300) * 10) / 10))).toEqual([]);
    });

    test('某个刻度只差几像素（排版误差）：不报刻度写错', () => {
      const ticks = BASE_TICKS.map(([y, v]): [number, string] => (v === '6.2' ? [y + 3, v] : [y, v]));
      expect(findAxisScaleIssues(scoreSvg(ticks, v => (v > 6.6 ? 40 : onScale(v))))
        .some(issue => issue.kind === 'axis-tick-misplaced')).toBe(false);
    });

    test('刻度等步长、位置不等距（错不止一个）→ axis-ticks-uneven，且判为核对不了', () => {
      const ticks: Array<[number, string]> = [[344, '5.8'], [300, '6.0'], [194, '6.2'], [150, '6.4'], [44, '6.6']];
      const svg = scoreSvg(ticks, v => (v > 6.6 ? 40 : onScale(v)));
      const issues = findAxisScaleIssues(svg);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ kind: 'axis-ticks-uneven', severe: true });
      expect(isAxisScaleCheckable(svg)).toBe(false);
    });

    test('没写 data-plot：不查「跑出绘图区」', () => {
      const svg = scoreSvg(BASE_TICKS, onScale).replace(' data-plot="60 40 640 340"', '');
      expect(findAxisScaleIssues(svg).some(issue => issue.kind === 'data-outside-plot')).toBe(false);
    });
  });

  test('isAxisScaleCheckable：非数据图 / 饼图返回 false，正常柱状图返回 true', () => {
    expect(isAxisScaleCheckable('<svg viewBox="0 0 200 100"><text x="10" y="20">流程</text></svg>')).toBe(false);
    expect(isAxisScaleCheckable(CORRECT_SVG)).toBe(true);
    expect(isAxisScaleCheckable(CORRECT_SVG.replace('data-chart="bar"', 'data-chart="pie"'))).toBe(false);
  });
});
