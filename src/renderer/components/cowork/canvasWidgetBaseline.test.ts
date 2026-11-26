import { describe, expect, test } from 'vitest';

import { CHART_HOVER_HELPERS_SOURCE, injectWidgetBaseline, readSvgWidgetAspect } from './canvasWidgetBaseline';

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
  type Helpers = {
    nwNearestIndex: (centers: number[], x: number) => number;
    nwParseBox: (raw: string | null) => { x0: number; y0: number; x1: number; y1: number } | null;
    nwGroupByX: <T extends { x: string }>(items: T[]) => Array<{ x: string; items: T[] }>;
    nwTooltipPos: (px: number, py: number, w: number, h: number, vw: number, vh: number, gap: number) => { left: number; top: number };
    nwInferKind: (raw: string | null, els: Array<{ tag: string; pct?: boolean; dashed?: boolean }>) => string | null;
  };
  const helpers = new Function(
    `${CHART_HOVER_HELPERS_SOURCE};return {nwNearestIndex,nwParseBox,nwGroupByX,nwTooltipPos,nwInferKind};`,
  )() as Helpers;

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

describe('readSvgWidgetAspect', () => {
  const wrap = (svg: string, bodyClass = ' class="svg-widget"') =>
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
