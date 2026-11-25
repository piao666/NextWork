import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { snapWidgetConnectors } from './widgetConnectorSnap';

const ARROW_DEFS = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker></defs>';

const svg = (body: string) => `<svg viewBox="0 0 680 400" width="100%">${ARROW_DEFS}${body}</svg>`;

const endpointIssues = (code: string) =>
  validateSvgGeometry(code).filter(issue => issue.kind === 'connector-endpoint-off-node');

describe('snapWidgetConnectors', () => {
  test('竖线终点差几像素没接到下一个节点顶边：吸到边上，x 不变（2026-11-20 Transformer 现场形态）', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <rect x="60" y="140" width="220" height="44"/>
      <g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
        <line x1="170" y1="84" x2="170" y2="128"/>
      </g>`);
    expect(endpointIssues(input)).toHaveLength(1);
    const { code, snapped } = snapWidgetConnectors(input);
    expect(snapped).toBe(1);
    expect(code).toContain('<line x1="170" y1="84" x2="170" y2="140"/>');
    expect(endpointIssues(code)).toHaveLength(0);
  });

  test('终点扎进框里同样吸回边上；起点悬空也一起修', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <rect x="60" y="140" width="220" height="44"/>
      <line x1="170" y1="90" x2="170" y2="150" marker-end="url(#arrow)"/>`);
    const { code, snapped } = snapWidgetConnectors(input);
    expect(snapped).toBe(2);
    expect(code).toContain('x1="170" y1="84" x2="170" y2="140"');
  });

  test('正交折线（残差回路）只动首尾端点，最后一段保持水平', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <rect x="60" y="200" width="220" height="44"/>
      <path d="M60 222 L34 222 L34 62 L50 62" marker-end="url(#arrow)" fill="none"/>`);
    const { code, snapped } = snapWidgetConnectors(input);
    expect(snapped).toBe(1);
    expect(code).toContain('d="M60 222 L34 222 L34 62 L60 62"');
  });

  test('polyline 同样处理', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <rect x="400" y="40" width="220" height="44"/>
      <polyline points="280,62 340,62 390,62" marker-end="url(#arrow)" fill="none"/>`);
    const { code, snapped } = snapWidgetConnectors(input);
    expect(snapped).toBe(1);
    expect(code).toContain('points="280,62 340,62 400,62"');
  });

  test('不带箭头的线（坐标轴、网格线）不动', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <line x1="170" y1="84" x2="170" y2="130" style="stroke:var(--muted)"/>`);
    const result = snapWidgetConnectors(input);
    expect(result.snapped).toBe(0);
    expect(result.code).toBe(input);
  });

  test('离所有形状都很远的箭头（有意指向空白）不动；已在边上的不动', () => {
    const input = svg(`
      <rect x="60" y="40" width="220" height="44"/>
      <rect x="60" y="140" width="220" height="44"/>
      <line x1="170" y1="84" x2="170" y2="140" marker-end="url(#arrow)"/>
      <line x1="400" y1="300" x2="500" y2="300" marker-end="url(#arrow)"/>`);
    const result = snapWidgetConnectors(input);
    expect(result.snapped).toBe(0);
    expect(result.code).toBe(input);
  });

  test('带 transform 的图整张跳过；marker 定义里的 path 不当连线', () => {
    const withTransform = svg(`
      <g transform="translate(10,0)"><rect x="60" y="40" width="220" height="44"/></g>
      <line x1="170" y1="84" x2="170" y2="130" marker-end="url(#arrow)"/>`);
    expect(snapWidgetConnectors(withTransform).snapped).toBe(0);
    const defsOnly = svg('<rect x="60" y="40" width="220" height="44"/>');
    expect(snapWidgetConnectors(defsOnly).code).toBe(defsOnly);
  });

  test('非 SVG 内容原样返回', () => {
    const html = '<!DOCTYPE html><html><body><div>hi</div></body></html>';
    expect(snapWidgetConnectors(html)).toEqual({ code: html, snapped: 0 });
  });
});
