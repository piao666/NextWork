import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

import { buildWidgetBaselineStyle, CHART_HOVER_HELPERS_SOURCE, injectWidgetBaseline, readSvgWidgetAspect } from './canvasWidgetBaseline';

const extractScript = (html: string): string => {
  const match = html.match(/<script data-nextwork-widget-svg-cap>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('svg cap script missing');
  return match[1];
};

type FakeShape = {
  tagName: string;
  attrs: Record<string, string>;
  style: { fill: string; stroke: string };
  parentElement: FakeShape | null;
  inDefs: boolean;
  // 模拟浏览器 computed style 的 SVG 默认值：fill=black、stroke=none。
  computed: { fill: string; stroke: string };
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  closest: (selector: string) => FakeShape | null;
};

type FakeTitle = { tagName: string; textContent: string; removed: boolean; remove: () => void };

type FakeSvg = {
  attrs: Record<string, string>;
  style: { maxWidth: string; marginLeft: string; marginRight: string; display: string };
  parentElement: null;
  bbox: { x: number; y: number; width: number; height: number };
  shapes: FakeShape[];
  children: FakeTitle[];
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  hasAttribute: (name: string) => boolean;
  getBBox: () => { x: number; y: number; width: number; height: number };
  querySelectorAll: (selector: string) => FakeShape[];
};

const makeTitle = (textContent: string, tagName = 'title'): FakeTitle => {
  const title: FakeTitle = { tagName, textContent, removed: false, remove: () => { title.removed = true; } };
  return title;
};

const makeShape = (
  tagName: string,
  attrs: Record<string, string> = {},
  options: { groupFill?: string; inDefs?: boolean } = {},
): FakeShape => {
  const group: FakeShape | null = options.groupFill === undefined ? null : {
    tagName: 'g',
    attrs: {},
    style: { fill: options.groupFill, stroke: '' },
    parentElement: null,
    inDefs: false,
    computed: { fill: 'black', stroke: 'none' },
    getAttribute: () => null,
    removeAttribute: () => undefined,
    closest: () => null,
  };
  const shape: FakeShape = {
    tagName,
    attrs,
    style: { fill: '', stroke: '' },
    parentElement: group,
    inDefs: options.inDefs ?? false,
    computed: { fill: 'black', stroke: 'none' },
    getAttribute: (name) => shape.attrs[name] ?? null,
    removeAttribute: (name) => { delete shape.attrs[name]; },
    closest: () => (shape.inDefs ? shape : null),
  };
  return shape;
};

const makeSvg = (
  viewBox: string,
  bbox: FakeSvg['bbox'],
  maxWidth = '',
  shapes: FakeShape[] = [],
  children: FakeTitle[] = [],
): FakeSvg => {
  const svg: FakeSvg = {
    attrs: { viewBox },
    style: { maxWidth, marginLeft: '', marginRight: '', display: 'block' },
    parentElement: null,
    bbox,
    shapes,
    children,
    getAttribute: (name) => svg.attrs[name] ?? null,
    setAttribute: (name, value) => { svg.attrs[name] = value; },
    hasAttribute: (name) => name in svg.attrs,
    getBBox: () => svg.bbox,
    querySelectorAll: () => svg.shapes,
  };
  return svg;
};

const runScript = (svgs: FakeSvg[]) => {
  const script = extractScript(injectWidgetBaseline('<html><head></head><body></body></html>'));
  const fn = new Function('document', 'addEventListener', 'getComputedStyle', script);
  fn(
    { querySelectorAll: () => svgs, fonts: undefined },
    () => undefined,
    // 内联 style 生效后，computed 随之变化。
    (el: FakeShape) => {
      if (!el.computed) return { display: 'block' };
      return {
        display: 'block',
        fill: el.style.fill || el.computed.fill,
        stroke: el.style.stroke || el.computed.stroke,
      };
    },
  );
};

describe('injectWidgetBaseline svg script', () => {
  test('expands the viewBox when content overflows and keeps 1:1 max-width', () => {
    const svg = makeSvg('0 0 760 640', { x: 20, y: 20, width: 750, height: 600 }, '760px');
    runScript([svg]);
    expect(svg.attrs.viewBox).toBe('0 0 780 640');
    expect(svg.style.maxWidth).toBe('780px');
  });

  test('leaves fitting content untouched and caps max-width to the viewBox width', () => {
    const svg = makeSvg('0 0 520 400', { x: 10, y: 10, width: 500, height: 380 });
    runScript([svg]);
    expect(svg.attrs.viewBox).toBe('0 0 520 400');
    expect(svg.style.maxWidth).toBe('min(100%,520px)');
  });

  test('expands toward negative coordinates too', () => {
    const svg = makeSvg('0 0 400 300', { x: -15, y: 0, width: 400, height: 300 });
    runScript([svg]);
    expect(svg.attrs.viewBox).toBe('-25 0 425 300');
    expect(svg.style.maxWidth).toBe('min(100%,425px)');
  });
});

describe('injectWidgetBaseline root title', () => {
  // 2026-11-25（用户登录流程图现场）：根 <title> 被浏览器弹成原生悬浮提示框，看起来像多了一个节点。
  const fit = { x: 20, y: 20, width: 600, height: 200 };

  test('root <title> moves to aria-label and is removed', () => {
    const title = makeTitle('用户登录流程图');
    const desc = makeTitle('用户输入凭据，校验后判定是否通过', 'desc');
    const svg = makeSvg('0 0 680 240', fit, '', [], [title, desc]);
    runScript([svg]);
    expect(title.removed).toBe(true);
    expect(svg.attrs['aria-label']).toBe('用户登录流程图');
    expect(desc.removed).toBe(false);
  });

  test('an existing aria-label is kept; the title is still removed', () => {
    const title = makeTitle('用户登录流程图');
    const svg = makeSvg('0 0 680 240', fit, '', [], [title]);
    svg.attrs['aria-label'] = '登录流程';
    runScript([svg]);
    expect(svg.attrs['aria-label']).toBe('登录流程');
    expect(title.removed).toBe(true);
  });
});

describe('injectWidgetBaseline connector safety net', () => {
  const bbox = { x: 10, y: 10, width: 400, height: 300 };

  test('open connectors without fill/stroke get fill:none and a visible stroke', () => {
    // 对应 `<g style="stroke-width:1">` 里的 `M140 76V136` 和 `M540 164H570V107H240`。
    const straight = makeShape('path', { d: 'M140 76V136' });
    const elbow = makeShape('path', { d: 'M540 164H570V107H240' });
    runScript([makeSvg('0 0 520 400', bbox, '', [straight, elbow])]);
    for (const shape of [straight, elbow]) {
      expect(shape.style.fill).toBe('none');
      expect(shape.style.stroke).toBe('var(--border-strong, #94a3b8)');
    }
  });

  test('line and polyline connectors are also repaired', () => {
    const line = makeShape('line');
    const poly = makeShape('polyline');
    runScript([makeSvg('0 0 520 400', bbox, '', [line, poly])]);
    expect(line.style.fill).toBe('none');
    expect(line.style.stroke).toBe('var(--border-strong, #94a3b8)');
    expect(poly.style.fill).toBe('none');
  });

  test('closed shapes, explicit fills and marker contents are left alone', () => {
    const closed = makeShape('path', { d: 'M0 0H10V10H0Z' });
    const filled = makeShape('path', { d: 'M0 0L10 5L0 10', fill: 'red' });
    const grouped = makeShape('path', { d: 'M0 0L10 5L0 10' }, { groupFill: 'var(--accent)' });
    const inMarker = makeShape('path', { d: 'M0 0L10 5L0 10' }, { inDefs: true });
    runScript([makeSvg('0 0 520 400', bbox, '', [closed, filled, grouped, inMarker])]);
    expect(closed.style.fill).toBe('');
    expect(filled.style.fill).toBe('');
    expect(grouped.style.fill).toBe('');
    expect(inMarker.style.fill).toBe('');
    // 有显式填充的非闭合形状不描边也不补描边（它靠填充可见）。
    expect(filled.style.stroke).toBe('');
  });

  test('connectors that already have a stroke keep it', () => {
    const styled = makeShape('path', { d: 'M0 0V50', fill: 'none' });
    styled.computed.stroke = 'rgb(1, 2, 3)';
    runScript([makeSvg('0 0 520 400', bbox, '', [styled])]);
    expect(styled.style.stroke).toBe('');
  });
});

describe('injectWidgetBaseline arc segment safety net', () => {
  // 2026-11-24 会话 01e03dcb：环形分段带 non-scaling-stroke，窗口窄于 680 时后几段消失。
  const bbox = { x: 10, y: 10, width: 400, height: 300 };

  test('arc segments (dash period ≈ circumference) drop non-scaling-stroke', () => {
    const ring = makeShape('circle', {
      r: '110',
      'vector-effect': 'non-scaling-stroke',
      'stroke-dasharray': '136.1 691.2',
    });
    runScript([makeSvg('0 0 680 400', bbox, '', [ring])]);
    expect(ring.attrs['vector-effect']).toBeUndefined();
    expect(ring.attrs['stroke-dasharray']).toBe('136.1 691.2');
  });

  test('short dashed circles and plain lines keep non-scaling-stroke', () => {
    const dashed = makeShape('circle', { r: '40', 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '4 4' });
    const line = makeShape('line', { 'vector-effect': 'non-scaling-stroke' });
    runScript([makeSvg('0 0 680 400', bbox, '', [dashed, line])]);
    expect(dashed.attrs['vector-effect']).toBe('non-scaling-stroke');
    expect(line.attrs['vector-effect']).toBe('non-scaling-stroke');
  });
});

describe('chart hover script', () => {
  type Box = { x0: number; x1: number; y0: number; y1: number; cx: number; cy: number };
  type Helpers = {
    nwNearestIndex: (centers: number[], x: number) => number;
    nwParseBox: (raw: string | null) => { x0: number; y0: number; x1: number; y1: number } | null;
    nwGroupByX: <T extends { x: string }>(items: T[]) => Array<{ x: string; items: T[] }>;
    nwTooltipPos: (px: number, py: number, w: number, h: number, vw: number, vh: number, gap: number) => { left: number; top: number };
    nwInferKind: (raw: string | null, els: Array<{ tag: string; pct?: boolean; dashed?: boolean }>) => string | null;
    nwIsHorizontalBars: (boxes: Array<Box | null>) => boolean;
    nwDedupeItems: <T extends { v: string; b: Box }>(items: T[]) => T[];
    nwSplitPanels: <T extends { b: Box }>(groups: Array<{ x: string; items: T[] }>, pos: (it: T) => number) => Array<{ x: string; key: string; items: T[] }>;
    nwPanelAxisX: (axisXs: number[], x0: number, fallback: number) => number;
  };
  const helpers = new Function(
    `${CHART_HOVER_HELPERS_SOURCE};return {nwNearestIndex,nwParseBox,nwGroupByX,nwTooltipPos,nwInferKind,nwIsHorizontalBars,nwDedupeItems,nwSplitPanels,nwPanelAxisX};`,
  )() as Helpers;

  // 2026-11-30 春节旅游「国内出游规模」：左右两个面板（人次 / 花费）各有 2025年、2026年两根柱，
  // 按 data-x 分组后左右两根「2026年」被当成同一列 —— 高亮带横跨两个面板、提示框把人次与花费
  // 当成同一类目的两个系列、右面板的数值回显画到了左面板的 y 轴上。
  const bar = (x: number, y: number, w: number, h: number): Box => ({ x0: x, x1: x + w, y0: y, y1: y + h, cx: x + w / 2, cy: y + h / 2 });
  const panelBars = [
    { x: '2025年', b: bar(85, 140, 70, 160) },
    { x: '2025年', b: bar(415, 138, 70, 162) },
    { x: '2026年', b: bar(205, 109, 70, 191) },
    { x: '2026年', b: bar(535, 107, 70, 193) },
  ];

  test('two side-by-side panels are not mistaken for horizontal bars', () => {
    expect(helpers.nwIsHorizontalBars(panelBars.map(it => it.b))).toBe(false);
  });

  test('same category in two panels splits into separate columns', () => {
    const split = helpers.nwSplitPanels(helpers.nwGroupByX(panelBars), it => it.b.cx);
    expect(split.map(g => [g.x, g.items.map(it => it.b.x0)])).toEqual([
      ['2025年', [85]], ['2025年', [415]], ['2026年', [205]], ['2026年', [535]],
    ]);
    expect(new Set(split.map(g => g.key)).size).toBe(4);
  });

  test('grouped bars of one category stay together', () => {
    const grouped = [
      { x: 'Q1', b: bar(100, 100, 20, 100) }, { x: 'Q1', b: bar(122, 120, 20, 80) },
      { x: 'Q2', b: bar(200, 90, 20, 110) }, { x: 'Q2', b: bar(222, 110, 20, 90) },
    ];
    const split = helpers.nwSplitPanels(helpers.nwGroupByX(grouped), it => it.b.cx);
    expect(split.map(g => g.items.length)).toEqual([2, 2]);
    expect(split.map(g => g.key)).toEqual(['Q1', 'Q2']);
  });

  test('each panel projects guides to its own y axis', () => {
    expect(helpers.nwPanelAxisX([60, 380], 535, 60)).toBe(380);
    expect(helpers.nwPanelAxisX([60, 380], 205, 60)).toBe(60);
    expect(helpers.nwPanelAxisX([], 535, 60)).toBe(60);
  });

  // 2026-11-30 春节旅游 Top10（横向条形图）：悬浮按竖向柱画，高亮带竖着横跨整根柱、准线垂到 x 轴中点。
  test('horizontal bars: left-aligned, equal-height bars stacked in separate rows', () => {
    const row = (y: number, w: number): Box => ({ x0: 56, x1: 56 + w, y0: y, y1: y + 22, cx: 56 + w / 2, cy: y + 11 });
    expect(helpers.nwIsHorizontalBars([row(48, 470), row(86, 423), row(124, 376)])).toBe(true);
    // 竖向柱：底边对齐、宽度一致，左边不对齐。
    const col = (x: number, h: number): Box => ({ x0: x, x1: x + 36, y0: 340 - h, y1: 340, cx: x + 18, cy: 340 - h / 2 });
    expect(helpers.nwIsHorizontalBars([col(89, 148), col(147, 121), col(205, 100)])).toBe(false);
    // 只有一根、或两根在同一行（重复绘制）不算。
    expect(helpers.nwIsHorizontalBars([row(48, 470)])).toBe(false);
    expect(helpers.nwIsHorizontalBars([row(48, 470), row(48, 470)])).toBe(false);
  });

  test('duplicate emphasis bars are echoed once', () => {
    const b: Box = { x0: 89, x1: 125, y0: 192, y1: 340, cx: 107, cy: 266 };
    const items = [{ v: '70%', b, id: 'base' }, { v: '70%', b: { ...b }, id: 'emphasis' }];
    expect(helpers.nwDedupeItems(items).map(it => it.id)).toEqual(['emphasis']);
    const grouped = [{ v: '10', b, id: 'a' }, { v: '8', b: { ...b, x0: 130, x1: 166 }, id: 'b' }];
    expect(helpers.nwDedupeItems(grouped)).toHaveLength(2);
  });

  // 2026-11-25 诊断包 7cbfcb81：分组柱状图根上漏写 data-chart，悬浮无高亮、无准线。
  test('chart kind: declared kind wins, missing kind is inferred from data elements', () => {
    expect(helpers.nwInferKind('bar', [])).toBe('bar');
    expect(helpers.nwInferKind(' Line ', [{ tag: 'rect' }])).toBe('line');
    expect(helpers.nwInferKind(null, [{ tag: 'rect' }, { tag: 'rect' }])).toBe('bar');
    expect(helpers.nwInferKind('grouped-bar', [{ tag: 'rect' }])).toBe('bar');
    expect(helpers.nwInferKind(null, [{ tag: 'rect' }, { tag: 'circle' }, { tag: 'circle' }])).toBe('bar');
    expect(helpers.nwInferKind(null, [{ tag: 'circle' }, { tag: 'circle' }])).toBe('line');
    expect(helpers.nwInferKind(null, [{ tag: 'circle', dashed: true }])).toBe('pie');
    expect(helpers.nwInferKind(null, [{ tag: 'path', pct: true }])).toBe('pie');
  });

  test('chart kind: no data elements, or a single point, stays untouched', () => {
    expect(helpers.nwInferKind(null, [])).toBeNull();
    expect(helpers.nwInferKind('', [])).toBeNull();
    expect(helpers.nwInferKind(null, [{ tag: 'circle' }])).toBeNull();
  });

  test('is injected after the svg cap script', () => {
    const html = injectWidgetBaseline('<html><head></head><body></body></html>');
    expect(html.indexOf('data-nextwork-widget-chart-hover')).toBeGreaterThan(html.indexOf('data-nextwork-widget-svg-cap'));
  });

  test('script body parses', () => {
    const html = injectWidgetBaseline('<html><head></head><body></body></html>');
    const body = /<script data-nextwork-widget-chart-hover>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    expect(() => new Function(body)).not.toThrow();
  });

  test('axis hover draws dashed guides without dynamic axis badges', () => {
    const html = injectWidgetBaseline('<html><head></head><body></body></html>');
    const body = /<script data-nextwork-widget-chart-hover>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const axisMove = body.slice(body.indexOf('const axisMove='), body.indexOf('const pieMove='));
    expect(axisMove).toContain('dash(ov,');
    expect(axisMove).toContain('showTip(');
    expect(body).toContain("'stroke-dasharray':'4 3'");
    expect(body).not.toContain('badge(');
    expect(body).not.toContain('const badge=');
  });

  test('nearest column picks the closest center', () => {
    expect(helpers.nwNearestIndex([100, 200, 300], 140)).toBe(0);
    expect(helpers.nwNearestIndex([100, 200, 300], 260)).toBe(2);
    expect(helpers.nwNearestIndex([], 10)).toBe(-1);
  });

  test('plot box parsing rejects malformed values', () => {
    expect(helpers.nwParseBox('60 40 480 300')).toEqual({ x0: 60, y0: 40, x1: 480, y1: 300 });
    expect(helpers.nwParseBox('60,40,480,300')).toEqual({ x0: 60, y0: 40, x1: 480, y1: 300 });
    expect(helpers.nwParseBox('480 40 60 300')).toBeNull();
    expect(helpers.nwParseBox(null)).toBeNull();
  });

  test('groups dual-axis points by category in first-seen order', () => {
    const groups = helpers.nwGroupByX([
      { x: '上海', v: 'a' }, { x: '北京', v: 'b' }, { x: '上海', v: 'c' },
    ]);
    expect(groups.map((g) => g.x)).toEqual(['上海', '北京']);
    expect(groups[0].items.map((it) => it.v)).toEqual(['a', 'c']);
  });

  test('tooltip flips near the right / bottom edges and stays in view', () => {
    expect(helpers.nwTooltipPos(100, 100, 120, 50, 800, 600, 12)).toEqual({ left: 112, top: 112 });
    expect(helpers.nwTooltipPos(750, 580, 120, 50, 800, 600, 12)).toEqual({ left: 618, top: 518 });
    expect(helpers.nwTooltipPos(20, 20, 400, 50, 300, 600, 12)).toEqual({ left: 4, top: 32 });
  });
});

describe('--viz-* 令牌契约（2026-12-03，规范正文改用 resources/widget-guidelines）', () => {
  const style = buildWidgetBaselineStyle();

  test('语义令牌别名到宿主令牌，随主题自动跟随', () => {
    expect(style).toContain('--viz-bg-primary:var(--card)');
    expect(style).toContain('--viz-text-primary:var(--text-strong)');
    expect(style).toContain('--viz-border-subtle:var(--border)');
    expect(style).toContain('--viz-info:var(--info)');
    expect(style).toContain('--viz-success:var(--ok)');
    expect(style).toContain('--viz-radius-md:var(--radius)');
    expect(style).toContain('--viz-font-sans:var(--font-body)');
  });

  test('8 色系 × 6 级都定义为绝对色值', () => {
    for (const hue of ['neutral', 'blue', 'teal', 'green', 'amber', 'coral', 'red', 'purple']) {
      for (const level of [50, 100, 300, 500, 700, 900]) {
        expect(style).toContain(`--viz-${hue}-${level}:`);
      }
    }
    // 抽查数值与 dsh _core.md §2 一致。
    expect(style).toContain('--viz-blue-500:#3B7DD8');
    expect(style).toContain('--viz-red-900:#521A1A');
  });

  test('旧柱状图的浅蓝数据柱提升到中间色，不全局改变节点和卡片色', () => {
    expect(style).toContain('svg[data-chart="bar"] rect[data-x][data-y]{--viz-blue-100:var(--viz-blue-300)}');
    expect(style).toContain('--viz-blue-100:#CFE3F9');
    expect(style).toContain('--viz-blue-300:#8FB8E8');
    expect(style).toContain('--viz-blue-500:#3B7DD8');
  });

  test('深色档整体镜像翻转：50↔900、100↔700、300↔500', () => {
    const dark = /\[data-viz-theme="dark"\]\{([^}]*)\}/.exec(style)?.[1] ?? '';
    expect(dark).toContain('--viz-blue-50:#12305C');
    expect(dark).toContain('--viz-blue-900:#EEF5FD');
    expect(dark).toContain('--viz-blue-100:#1E4E96');
    expect(dark).toContain('--viz-blue-700:#CFE3F9');
    // 6 级色阶镜像没有不动点：level 500 映射到浅色档的 300 值，level 300 映射到 500 值。
    expect(dark).toContain('--viz-blue-500:#8FB8E8');
    expect(dark).toContain('--viz-blue-300:#3B7DD8');
  });

  test('注入 data-viz-theme 脚本，并跟随父页面主题消息', () => {
    const html = injectWidgetBaseline('<html><head></head><body></body></html>');
    const body = /<script data-nextwork-widget-viz-theme>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    expect(body).toBeTruthy();
    expect(body).toContain("setAttribute('data-viz-theme'");
    expect(body).toContain('openclaw:widget-theme');
    expect(body).toContain("data.mode==='dark'");
    expect(() => new Function(body)).not.toThrow();
  });

  test('主题脚本排在基线样式之后、其他脚本之前', () => {
    const html = injectWidgetBaseline('<html><head></head><body></body></html>');
    const styleAt = html.indexOf('data-nextwork-widget-baseline');
    const vizAt = html.indexOf('data-nextwork-widget-viz-theme');
    const capAt = html.indexOf('data-nextwork-widget-svg-cap');
    expect(vizAt).toBeGreaterThan(styleAt);
    expect(capAt).toBeGreaterThan(vizAt);
  });
});

describe('readSvgWidgetAspect', () => {  const wrap = (svg: string, bodyClass = ' class="svg-widget"') =>
    `<!doctype html><html><head><style>svg{}</style></head><body${bodyClass}><script>1</script>${svg}<script>2</script></body></html>`;

  test('uses the inline max-width as display width and keeps the viewBox ratio', () => {
    // 现场 cv_3f13fac0：viewBox 960×580 + max-width:960px，在 800 宽卡片里应显示约 483 高。
    const aspect = readSvgWidgetAspect(wrap('<svg width="100%" viewBox="0 0 960 580" style="max-width:960px;display:block">'));
    expect(aspect).toEqual({ width: 960, height: 580 });
  });

  test('falls back to the viewBox width when no max-width is set', () => {
    expect(readSvgWidgetAspect(wrap('<svg viewBox="0 0 680 340">'))).toEqual({ width: 680, height: 340 });
  });

  test('returns null for non-svg widgets and malformed viewBoxes', () => {
    expect(readSvgWidgetAspect(wrap('<svg viewBox="0 0 680 340">', ''))).toBeNull();
    expect(readSvgWidgetAspect(wrap('<svg viewBox="0 0 0 340">'))).toBeNull();
    expect(readSvgWidgetAspect(wrap('<svg>'))).toBeNull();
  });
});

describe('--viz-accent / --viz-font-serif（规范引用了但此前没有别名）', () => {
  test('都定义到宿主令牌，随主题跟随', () => {
    const style = buildWidgetBaselineStyle();
    expect(style).toContain('--viz-accent:var(--accent)');
    expect(style).toContain('--viz-accent-fill:var(--accent-fill)');
    expect(style).toContain('--viz-font-serif:var(--font-body)');
  });

  test('规范正文里出现的每个 --viz-* 令牌都有定义（只改一处的失误在这里暴露）', () => {
    const style = buildWidgetBaselineStyle();
    const defined = new Set(
      [...style.matchAll(/(--viz-[a-z0-9-]+)\s*:/g)].map(match => match[1]),
    );
    for (const hue of ['neutral', 'blue', 'teal', 'green', 'amber', 'coral', 'red', 'purple']) {
      for (const level of [50, 100, 300, 500, 700, 900]) defined.add(`--viz-${hue}-${level}`);
    }
    const guidelinesDir = path.join(process.cwd(), 'resources', 'widget-guidelines');
    const files = fs.readdirSync(guidelinesDir).filter(file => file.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    const missing: string[] = [];
    // `--viz-bg-*` / `--viz-text-*` / `--viz-border-*` 是文档里指代一整族的写法，不是令牌。
    const familyPrefix = /^--viz-(bg|text|border)-$/;
    for (const file of files) {
      const text = fs.readFileSync(path.join(guidelinesDir, file), 'utf8');
      for (const match of text.matchAll(/--viz-[a-z0-9-]+/g)) {
        if (familyPrefix.test(match[0])) continue;
        if (!defined.has(match[0])) missing.push(`${file}: ${match[0]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('排版与描边默认值对齐规范（2026-12-04，对标 WorkBuddy）', () => {
  const style = buildWidgetBaselineStyle();

  test('标题字号 h1 15 / h2 14 / h3 13，字重只用 500（覆盖引擎默认的 18/16/14 + 600）', () => {
    expect(style).toContain('h1,h2,h3{font-weight:500}');
    expect(style).toContain('h1{font-size:15px}h2{font-size:14px}h3{font-size:13px}');
    expect(style).toContain('.metric{font-weight:500}');
  });

  test('表单控件与卡片边框 0.5px（引擎默认 1px）', () => {
    expect(style).toContain('button,input,select,textarea,.card{border-width:0.5px}');
  });

  test('基线样式排在引擎样式之后，同优先级选择器才能覆盖', () => {
    const engine = '<html><head><style>h1{font-size:18px}</style></head><body></body></html>';
    const html = injectWidgetBaseline(engine);
    expect(html.indexOf('data-nextwork-widget-baseline')).toBeGreaterThan(html.indexOf('h1{font-size:18px}'));
    expect(html.indexOf('data-nextwork-widget-baseline')).toBeLessThan(html.indexOf('</head>'));
  });
});
