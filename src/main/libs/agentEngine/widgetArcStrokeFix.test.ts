import { describe, expect, test } from 'vitest';

import { fixWidgetArcStroke } from './widgetArcStrokeFix';
import { findPieGeometryIssues } from './widgetPieGeometry';

/**
 * 2026-11-24 会话 01e03dcb（饼图改环形图）：分段 circle 带 non-scaling-stroke，
 * 聊天窗口窄于 680 时 D、E 段消失，放大窗口才完整。
 */
const segment = (x: string, drawn: number, offset: number, extra = ' vector-effect="non-scaling-stroke"') =>
  `<circle cx="340" cy="180" r="110" fill="none" stroke="var(--ok)" stroke-width="36" stroke-linecap="butt"${extra}\n      stroke-dasharray="${drawn} 691.2" stroke-dashoffset="${offset}"\n      data-x="${x}" data-y="${x}" data-pct="${x === 'A' ? 20 : x === 'B' ? 30 : x === 'C' ? 10 : x === 'D' ? 25 : 15}%"/>`;

const scene = (extra?: string) => `<svg width="100%" style="max-width:680px;display:block;margin:0 auto" viewBox="0 0 680 400" data-chart="pie">
  <g transform="rotate(-90 340 180)">
    ${segment('A', 136.1, 0, extra)}
    ${segment('B', 205.4, -138.1, extra)}
    ${segment('C', 67.1, -345.5, extra)}
    ${segment('D', 170.8, -414.6, extra)}
    ${segment('E', 101.6, -587.4, extra)}
  </g>
  <line x1="0" y1="390" x2="680" y2="390" stroke="var(--muted)" vector-effect="non-scaling-stroke"/>
</svg>`;

describe('fixWidgetArcStroke', () => {
  test('现场形态：5 个环形分段全部去掉 non-scaling-stroke，其余属性不动', () => {
    const { code, fixed } = fixWidgetArcStroke(scene());
    expect(fixed).toBe(5);
    expect(code.match(/<circle[^>]*>/g)?.some(tag => tag.includes('vector-effect'))).toBe(false);
    expect(code).toContain('stroke-dasharray="101.6 691.2" stroke-dashoffset="-587.4"');
    expect(code).toContain('stroke-width="36"');
    // 普通线条的 non-scaling-stroke 保留（画布规范要求）
    expect(code).toContain('<line x1="0" y1="390" x2="680" y2="390" stroke="var(--muted)" vector-effect="non-scaling-stroke"/>');
    // 修完几何不变，校验照样通过
    expect(findPieGeometryIssues(code)).toEqual([]);
  });

  test('style 写法同样去掉，保留其他声明', () => {
    const svg = '<svg><circle cx="50" cy="50" r="40" style="fill:none;vector-effect: non-scaling-stroke;stroke:red" stroke-dasharray="100 251.3"/></svg>';
    const { code, fixed } = fixWidgetArcStroke(svg);
    expect(fixed).toBe(1);
    expect(code).toContain('style="fill:none;stroke:red"');
  });

  test('style 只剩 vector-effect：整个 style 去掉', () => {
    const svg = '<circle cx="50" cy="50" r="40" style="vector-effect:non-scaling-stroke" stroke-dasharray="100 251.3"/>';
    expect(fixWidgetArcStroke(svg).code).toBe('<circle cx="50" cy="50" r="40" stroke-dasharray="100 251.3"/>');
  });

  test('没有 data-* 的进度环也处理（dasharray 周期 ≈ 周长）', () => {
    const svg = '<circle cx="50" cy="50" r="40" fill="none" stroke="red" vector-effect="non-scaling-stroke" stroke-dasharray="180 251.3"/>';
    expect(fixWidgetArcStroke(svg).fixed).toBe(1);
  });

  test('普通虚线圆、无 dasharray 的圆、没有 vector-effect 的段：原样返回', () => {
    const dashed = '<circle cx="50" cy="50" r="40" fill="none" stroke="red" vector-effect="non-scaling-stroke" stroke-dasharray="4 4"/>';
    const solid = '<circle cx="50" cy="50" r="40" fill="none" stroke="red" vector-effect="non-scaling-stroke"/>';
    const clean = scene('');
    for (const svg of [dashed, solid, clean]) {
      expect(fixWidgetArcStroke(svg)).toEqual({ code: svg, fixed: 0 });
    }
  });

  test('奇数个 dasharray 值按重复一遍算周期', () => {
    // "126" → 周期 252 ≥ 0.9 × 251.3
    const svg = '<circle cx="50" cy="50" r="40" vector-effect="non-scaling-stroke" stroke-dasharray="126"/>';
    expect(fixWidgetArcStroke(svg).fixed).toBe(1);
  });
});
