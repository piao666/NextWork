import { describe, expect, test } from 'vitest';

import { findBarAxisOverlapIssues } from './widgetBarAxisOverlap';
import { fixWidgetPlotBounds } from './widgetPlotBoundsFix';
import { validateSvgGeometry } from './canvasGeometryValidator';

/**
 * 2026-12-02 诊断包 d922c759（cv_737d528d）现场形态：首根强调柱画在 y 轴（x=60）左边，
 * x=38–66 盖住右对齐在 x=52 的刻度列。三条原有检查都看不见：
 *   - 文字压框跳过带 data-x 的柱；文字压线只查带箭头的线；刻度贴轴被放行；
 *   - 柱顶标签与刻度只差 1px，内缩后不相交。
 */
const TICKS = [['0', 324], ['2', 254], ['4', 184], ['6', 114], ['8', 44]];

const build = (beijingX: number): string => [
  '<svg data-chart="bar" viewBox="0 0 680 380">',
  '<line x1="60" y1="40" x2="60" y2="320"/>',
  '<line x1="60" y1="320" x2="640" y2="320"/>',
  '<g style="font-size:12px;fill:var(--muted);text-anchor:end">',
  ...TICKS.map(([v, y]) => `<text x="52" y="${y}">${v}</text>`),
  '</g>',
  `<rect x="${beijingX}" y="110" width="28" height="210" rx="4" data-x="北京" data-y="6次"/>`,
  '<rect x="88" y="215" width="28" height="105" rx="4" data-x="上海" data-y="5次"/>',
  '<rect x="138" y="180" width="28" height="140" rx="4" data-x="武汉" data-y="4次"/>',
  '<g style="font-size:12px;text-anchor:middle">',
  '<text x="52" y="102">6</text>',
  '<text x="102" y="207">5</text>',
  '<text x="152" y="172">4</text>',
  '</g>',
  '<g style="font-size:12px;fill:var(--muted);text-anchor:middle">',
  '<text x="52" y="340">北京</text>',
  '<text x="102" y="340">上海</text>',
  '<text x="152" y="340">武汉</text>',
  '</g>',
  '</svg>',
].join('');

describe('findBarAxisOverlapIssues', () => {
  test('现场：首根柱伸到 y 轴左边盖住刻度 → severe，点名柱与刻度', () => {
    const issues = findBarAxisOverlapIssues(build(38));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'data-bar-over-axis-label', severe: true });
    expect(issues[0].description).toContain('柱「北京」盖住刻度「0」');
    // 0 / 2 / 4 / 6 四档全被这根柱压住；描述只列前 3 处，第 4 处用「等 N 处」带过。
    expect(issues[0].description).toContain('等 4 处');
    expect(issues[0].description).toContain('x=60');
  });

  test('柱都在绘图区内 → 不报', () => {
    expect(findBarAxisOverlapIssues(build(66))).toEqual([]);
  });

  test('柱顶标签与刻度同列同值不算「盖住」（标签在柱上方，不压在柱身上）', () => {
    const svg = build(66);
    expect(findBarAxisOverlapIssues(svg)).toEqual([]);
  });

  test('柱顶标签写在父级 <g> 的 text-anchor 下也按右对齐估算', () => {
    // 刻度列整列写在 <g text-anchor:end> 的 style 里（现场写法）。
    const svg = build(38).replace(
      '<g style="font-size:12px;fill:var(--muted);text-anchor:end">',
      '<g style="font-size:12px;fill:var(--muted);text-anchor: end;">',
    );
    expect(findBarAxisOverlapIssues(svg).length).toBe(1);
  });

  test('横向条形图（柱左边对齐同一 x）不按这条判', () => {
    const horizontal = [
      '<svg data-chart="bar" viewBox="0 0 680 380">',
      '<line x1="60" y1="40" x2="60" y2="320"/>',
      '<line x1="60" y1="320" x2="640" y2="320"/>',
      '<g style="text-anchor:end"><text x="52" y="120">10</text><text x="52" y="180">20</text><text x="52" y="240">0</text></g>',
      ...[0, 1, 2].map(i => `<rect x="60" y="${110 + i * 60}" width="${180 - i * 40}" height="24" data-x="项${i}" data-y="${10 + i}"/>`),
      '</svg>',
    ].join('');
    expect(findBarAxisOverlapIssues(horizontal)).toEqual([]);
  });

  test('接到几何校验里：validateSvgGeometry 能报出来（其余检查看不见）', () => {
    const kinds = validateSvgGeometry(build(38)).map(issue => issue.kind);
    expect(kinds).toContain('data-bar-over-axis-label');
  });

  test('重排之后不再报（修正器与校验器口径一致）', () => {
    const fixed = fixWidgetPlotBounds(build(38)).code;
    expect(findBarAxisOverlapIssues(fixed)).toEqual([]);
  });
});
