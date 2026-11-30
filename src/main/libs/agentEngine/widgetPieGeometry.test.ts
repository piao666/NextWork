import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findPieGeometryIssues, PIE_SEGMENT_GAP_PX } from './widgetPieGeometry';

/**
 * 饼图分段校验（2026-11-24 会话 d17cc773：柱状图改饼图，出图模型用 path 圆弧手算扇形，
 * C 段 40% 只剩一个小三角，原几何校验 issues=0 放行）。
 */

const R = 80;
const C = 2 * Math.PI * R;
const round = (value: number) => Math.round(value * 10) / 10;

type Seg = { x: string; y: string; pct: number; drawn?: number; offset?: number };

/** 按提示词公式画一张环形图；可逐段覆盖 drawn / offset 制造错误。 */
const ringSvg = (segments: Seg[], { annotate = true } = {}) => {
  let cumulative = 0;
  const circles = segments.map(segment => {
    const length = C * (segment.pct / 100);
    const drawn = segment.drawn ?? round(length - PIE_SEGMENT_GAP_PX);
    const offset = segment.offset ?? round(-cumulative);
    cumulative += length;
    const data = annotate ? ` data-x="${segment.x}" data-y="${segment.y}" data-pct="${segment.pct}%"` : '';
    return `<circle cx="200" cy="160" r="${R}" fill="none" stroke="var(--ok)" stroke-width="32" stroke-linecap="butt" stroke-dasharray="${drawn} ${round(C)}" stroke-dashoffset="${offset}"${data}/>`;
  }).join('');
  return `<svg viewBox="0 0 400 320" data-chart="pie"><g transform="rotate(-90 200 160)">${circles}</g>`
    + '<text x="200" y="150" text-anchor="middle" font-size="12" data-pie-center="label">合计</text>'
    + '<text x="200" y="176" text-anchor="middle" font-size="24" data-pie-center="value">300 件</text></svg>';
};

const ABC: Seg[] = [
  { x: 'A', y: '100 件', pct: 33.3 },
  { x: 'B', y: '80 件', pct: 26.7 },
  { x: 'C', y: '120 件', pct: 40 },
];

describe('findPieGeometryIssues', () => {
  test('按公式画的环形图零 issue（公式与校验同源）', () => {
    expect(findPieGeometryIssues(ringSvg(ABC))).toEqual([]);
    expect(validateSvgGeometry(ringSvg(ABC)).filter(issue => issue.kind.startsWith('pie-'))).toEqual([]);
  });

  test('现场形态：path 圆弧手算扇形 → pie-arc-path（severe），要求改用 circle 分段', () => {
    const svg = '<svg viewBox="0 0 680 300" data-chart="pie">'
      + '<path d="M240,170 L240,60 A110,110 0 0,1 335,225 Z" fill="var(--accent-fill)" data-x="A" data-y="100 件" data-pct="33.3%"/>'
      + '<path d="M240,170 L335,225 A110,110 0 0,1 240,280 Z" fill="var(--accent-fill)" data-x="B" data-y="80 件" data-pct="26.7%"/>'
      + '<path d="M240,170 L240,280 A110,110 0 0,1 175,255 Z" fill="var(--accent-fill)" data-x="C" data-y="120 件" data-pct="40%"/>'
      + '</svg>';
    const issues = findPieGeometryIssues(svg);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'pie-arc-path', severe: true });
    expect(issues[0].description).toContain('stroke-dasharray');
    // 经主校验入口同样报出（出图服务的 severe 修复与重驱都走这里）
    expect(validateSvgGeometry(svg).some(issue => issue.kind === 'pie-arc-path' && issue.severe)).toBe(true);
  });

  test('没标 data-* 的手画扇形（≥2 个闭合扇形共用圆心）同样打回', () => {
    const svg = '<svg viewBox="0 0 400 300">'
      + '<path d="M200 150 L200 50 A100 100 0 0 1 286 200 Z" fill="red"/>'
      + '<path d="M200 150 L286 200 A100 100 0 1 1 200 50 Z" fill="blue"/>'
      + '</svg>';
    expect(findPieGeometryIssues(svg).map(issue => issue.kind)).toEqual(['pie-arc-path']);
  });

  test('段长与 data-pct 不符 → pie-segment-mismatch，并给出该段应写的数值', () => {
    const wrong = ABC.map(segment => (segment.x === 'C' ? { ...segment, drawn: 60 } : segment));
    const issues = findPieGeometryIssues(ringSvg(wrong));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'pie-segment-mismatch', severe: true });
    expect(issues[0].description).toContain('「C」');
    expect(issues[0].description).toContain(`stroke-dasharray="${round(C * 0.4 - PIE_SEGMENT_GAP_PX)} ${round(C)}"`);
  });

  test('段长对但起点没接上（dashoffset 写错）→ 报起点', () => {
    const wrong = ABC.map(segment => (segment.x === 'B' ? { ...segment, offset: 0 } : segment));
    const issues = findPieGeometryIssues(ringSvg(wrong));
    expect(issues.map(issue => issue.description).join('\n')).toContain('起点与前一段没有首尾相接');
  });

  test('根节点标了 data-chart="pie" 但段没标 data-pct：只核对合起来是不是一整圈', () => {
    expect(findPieGeometryIssues(ringSvg(ABC, { annotate: false }))).toEqual([]);
    const short = ABC.map(segment => (segment.x === 'C' ? { ...segment, drawn: 60 } : segment));
    const issues = findPieGeometryIssues(ringSvg(short, { annotate: false }));
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('缺一块');
  });

  test('段长 / 起点都对但 dasharray 间隔不足一整圈 → 报周期过短，要求第二个数写周长', () => {
    const half = ringSvg(ABC).replaceAll(` ${round(C)}"`, ` ${round(C / 2)}"`);
    const issues = findPieGeometryIssues(half);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'pie-segment-mismatch', severe: true });
    expect(issues[0].description).toContain('「A」、「B」、「C」');
    expect(issues[0].description).toContain(`短于周长 ${round(C)}`);
    // 没标 data-pct 的同样报
    const unannotated = ringSvg(ABC, { annotate: false }).replaceAll(` ${round(C)}"`, ` ${round(C / 2)}"`);
    expect(findPieGeometryIssues(unannotated).some(issue => issue.description.includes('短于周长'))).toBe(true);
  });

  test('非饼图不受影响：圆角连线（开放圆弧 path）、虚线装饰圆', () => {
    const flow = '<svg viewBox="0 0 400 300">'
      + '<path d="M100 50 L180 50 A10 10 0 0 1 190 60 L190 120" fill="none" marker-end="url(#arrow)"/>'
      + '<path d="M100 150 L180 150 A10 10 0 0 1 190 160 L190 220" fill="none" marker-end="url(#arrow)"/>'
      + '<circle cx="300" cy="150" r="40" fill="none" stroke-dasharray="4 4"/>'
      + '<circle cx="300" cy="150" r="40" fill="none" stroke-dasharray="6 2"/>'
      + '</svg>';
    expect(findPieGeometryIssues(flow)).toEqual([]);
  });
});
