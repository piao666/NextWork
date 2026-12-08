import { describe, expect, test } from 'vitest';

import { resolveWidgetSurface } from './widgetRenderKind';
import { parseWidgetModule } from './widgetRenderRouting';

const HTML_CARD = '<div style="display:grid;gap:12px"><h2 class="sr-only">资讯</h2></div>';
const SVG_DIAGRAM = '<svg viewBox="0 0 680 260"><rect/></svg>';

describe('产物形态判定（2026-12-03 P0）', () => {
  test('说明书点了 mockup / interactive：HTML，不看代码', () => {
    // 出图模型违规写了 SVG 也要按 HTML 校验，否则 SVG 管线会悄悄放行。
    expect(resolveWidgetSurface(SVG_DIAGRAM, parseWidgetModule('模块: mockup'))).toBe('html');
    expect(resolveWidgetSurface(SVG_DIAGRAM, parseWidgetModule('模块: interactive'))).toBe('html');
  });

  test('diagram / chart / art：SVG', () => {
    for (const module of ['diagram', 'chart', 'art']) {
      expect(resolveWidgetSurface(HTML_CARD, parseWidgetModule(`模块: ${module}`))).toBe('svg');
    }
  });

  test('没有模块行时按代码形态推断（主模型直接写代码 / 老会话重画）', () => {
    expect(resolveWidgetSurface(HTML_CARD, null)).toBe('html');
    expect(resolveWidgetSurface(SVG_DIAGRAM, null)).toBe('svg');
    expect(resolveWidgetSurface('<html><body>x</body></html>', null)).toBe('html');
  });

  test('看板类大段 HTML（含内联小图标）仍判 HTML', () => {
    const card = `<div><svg width="12" height="12"><path d="M2 6h8"/></svg>标题</div>`;
    expect(resolveWidgetSurface(card, null)).toBe('html');
  });
});
