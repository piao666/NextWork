import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findDataMarkBoundsIssues } from './widgetDataMarkBounds';
import { SCORE_FIELD_SVG as SCORE_FIELD } from './widgetScoreField.test.helpers';

const SCORES = [6.0, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7];

/** 正确画法：刻度 5.8–6.8（0.2 一档、5 个区间，每档 48px），8 天等距排在 60–640 内，都带标注。 */
const correctScoreSvg = (annotated = true) => {
  const yOf = (v: number) => Math.round((280 - ((v - 5.8) / 0.2) * 48) * 10) / 10;
  const xOf = (i: number) => 96 + i * 76;
  const points = SCORES.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ');
  const circles = SCORES.map((v, i) => (annotated
    ? `<circle cx="${xOf(i)}" cy="${yOf(v)}" r="3" data-x="第${i + 1}天" data-y="${v.toFixed(1)}"/>`
    : `<circle cx="${xOf(i)}" cy="${yOf(v)}" r="3"/>`)).join('');
  return `<svg viewBox="0 0 680 340" data-chart="line" data-plot="60 40 640 280">`
    + [280, 232, 184, 136, 88, 40].map(y => `<line x1="60" y1="${y}" x2="640" y2="${y}"/>`).join('')
    + ['5.8', '6.0', '6.2', '6.4', '6.6', '6.8'].map((t, i) => `<text x="52" y="${284 - i * 48}" text-anchor="end">${t}</text>`).join('')
    + `<polyline points="${points}" fill="none"/>${circles}</svg>`;
};

describe('findDataMarkBoundsIssues', () => {
  test('现场 cv_988：折线末端冲出绘图区 → 越界 + 漏标注，都是 severe', () => {
    const issues = findDataMarkBoundsIssues(SCORE_FIELD);
    expect(issues.map(issue => issue.kind)).toEqual(['data-mark-outside-plot', 'data-annotation-missing']);
    expect(issues.every(issue => issue.severe)).toBe(true);
    const outside = issues[0].description;
    expect(outside).toContain('(599,0)');
    expect(outside).toContain('(640,-40)');
    expect(outside).toContain('上沿 y=40');
    // 第 6 天正好压在顶部网格线上，不算越界。
    expect(outside).not.toContain('(516,40)');
  });

  test('现场 cv_988 走完整几何校验：不再是 0 issue', () => {
    const kinds = validateSvgGeometry(SCORE_FIELD).filter(issue => issue.severe).map(issue => issue.kind);
    expect(kinds).toContain('data-mark-outside-plot');
    expect(kinds).toContain('data-annotation-missing');
  });

  test('正确画法：零 issue', () => {
    expect(findDataMarkBoundsIssues(correctScoreSvg())).toEqual([]);
  });

  test('点都在绘图区内但漏写 data-x / data-y：只报漏标注', () => {
    expect(findDataMarkBoundsIssues(correctScoreSvg(false)).map(issue => issue.kind)).toEqual(['data-annotation-missing']);
  });

  test('带标注的点跑出绘图区、比例尺校验已报 data-outside-plot：整体校验不重复报', () => {
    const svg = SCORE_FIELD.replace(/<circle cx="(\d+)" cy="(-?\d+)" r="3"\/>/g, (_m, cx: string, cy: string) => {
      const i = [101, 184, 267, 350, 433, 516, 599, 640].indexOf(Number(cx));
      return `<circle cx="${cx}" cy="${cy}" r="3" data-x="第${i + 1}天" data-y="${SCORES[i].toFixed(1)}"/>`;
    });
    const kinds = validateSvgGeometry(svg).map(issue => issue.kind);
    expect(kinds).toContain('data-outside-plot');
    expect(kinds).not.toContain('data-mark-outside-plot');
    expect(kinds).not.toContain('data-annotation-missing');
  });

  test('data-plot 写得比网格线窄：网格范围内的点不误报', () => {
    const svg = correctScoreSvg().replace('data-plot="60 40 640 280"', 'data-plot="60 60 640 280"');
    expect(findDataMarkBoundsIssues(svg)).toEqual([]);
  });

  test('没写 data-plot：按 viewBox 查，出了画布才报', () => {
    const inside = correctScoreSvg().replace(' data-plot="60 40 640 280"', '');
    expect(findDataMarkBoundsIssues(inside)).toEqual([]);
    const outside = inside.replace(/cy="(\d+(?:\.\d+)?)" r="3" data-x="第8天"/, 'cy="-20" r="3" data-x="第8天"')
      .replace(/ (\d+),(\d+(?:\.\d+)?)" fill="none"/, ' $1,-20" fill="none"');
    expect(findDataMarkBoundsIssues(outside).map(issue => issue.kind)).toEqual(['data-mark-outside-plot']);
  });

  test('流程图（没有 data-chart、没有 data-x）：不查', () => {
    const flow = '<svg viewBox="0 0 400 200"><circle cx="50" cy="-30" r="20"/><circle cx="350" cy="-30" r="20"/>'
      + '<polyline points="50,-30 350,-30"/></svg>';
    expect(findDataMarkBoundsIssues(flow)).toEqual([]);
  });

  test('饼图：不查', () => {
    expect(findDataMarkBoundsIssues('<svg viewBox="0 0 300 300" data-chart="pie"><circle cx="150" cy="150" r="80"/></svg>')).toEqual([]);
  });

  test('带箭头的折线（标注箭头）不当成数据线', () => {
    const svg = correctScoreSvg()
      .replace('</svg>', '<polyline points="96,280 172,232 172,-30" marker-end="url(#arrow)"/></svg>');
    expect(findDataMarkBoundsIssues(svg)).toEqual([]);
  });

  test('分组带 translate：坐标不在根坐标系，整图跳过', () => {
    const svg = SCORE_FIELD.replace('<g style="fill:var(--accent-fill)">', '<g transform="translate(0,60)" style="fill:var(--accent-fill)">');
    expect(findDataMarkBoundsIssues(svg)).toEqual([]);
  });

  test('柱状图：带 data-x 的柱顶冲出绘图区也报', () => {
    const svg = '<svg viewBox="0 0 400 300" data-chart="bar" data-plot="40 20 380 260">'
      + '<rect x="60" y="100" width="40" height="160" data-x="1月" data-y="80"/>'
      + '<rect x="140" y="-10" width="40" height="270" data-x="2月" data-y="140"/></svg>';
    const issues = findDataMarkBoundsIssues(svg);
    expect(issues.map(issue => issue.kind)).toEqual(['data-mark-outside-plot']);
    expect(issues[0].description).toContain('(140,-10)');
  });
});
