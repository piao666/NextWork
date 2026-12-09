import { describe, expect, test } from 'vitest';

import { fixWidgetDecisionBranchStyles } from './widgetDecisionBranchStyleFix';

const MARKER = '<defs><marker id="arrow"><path d="M2 1L8 5L2 9" style="fill:none;stroke:context-stroke"/></marker></defs>';

const svg = (body: string, attrs = '') => `<svg viewBox="0 0 400 280"${attrs}>${MARKER}${body}</svg>`;

const diamond = '<polygon points="120,20 180,60 120,100 60,60" style="fill:var(--viz-blue-50);stroke:var(--viz-blue-500)"/>';

const scene = (noEdge: string, noLabel = '<text x="130" y="145" style="font-size:13px;fill:var(--viz-blue-500)">否</text>') => svg(`
  ${diamond}
  <text x="120" y="60" text-anchor="middle">通过？</text>
  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="180" y1="60" x2="300" y2="60"/>
    ${noEdge}
  </g>
  <g style="fill:var(--viz-blue-500)">
    <text x="220" y="48">是</text>
    ${noLabel}
  </g>
  <line x1="40" y1="145" x2="220" y2="145" style="stroke:var(--viz-blue-500)" marker-end="url(#arrow)"/>
`);

describe('fixWidgetDecisionBranchStyles', () => {
  test.each([
    ['line', '<line x1="120" y1="100" x2="120" y2="220"/>'],
    ['polyline', '<polyline points="120,100 120,180 220,180 220,220"/>'],
    ['path', '<path d="M120 100 V180 H220 V220"/>'],
  ])('把“否”及唯一对应的 %s 判定出边改成异常红色虚线', (_kind, noEdge) => {
    const input = scene(noEdge);
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.fixedLabels).toBe(1);
    expect(result.fixedEdges).toBe(1);
    expect(result.code).toContain('fill: var(--viz-danger)');
    expect(result.code).toContain('stroke: var(--viz-danger); stroke-dasharray: 4 3; vector-effect: non-scaling-stroke');
    expect(result.code).toContain('<line x1="180" y1="60" x2="300" y2="60"/>');
    expect(result.code).toContain('<line x1="40" y1="145" x2="220" y2="145" style="stroke:var(--viz-blue-500)"');
    expect(result.code).toContain('stroke:context-stroke');
  });

  test('内联异常样式覆盖父组蓝色，并保留无关排版与 marker 属性', () => {
    const input = scene(
      '<line x1="120" y1="100" x2="120" y2="220" stroke="blue" stroke-dasharray="none" vector-effect="none" style="stroke-linecap:round;stroke:blue"/>',
      '<text x="130" y="145" fill="blue" style="font-size:13px;font-weight:600;fill:blue">否</text>',
    );
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.code).toContain('style="stroke-linecap:round; stroke: var(--viz-danger); stroke-dasharray: 4 3; vector-effect: non-scaling-stroke"');
    expect(result.code).toContain('style="font-size:13px; font-weight:600; fill: var(--viz-danger)"');
    expect(result.code).not.toContain('stroke-dasharray="none"');
    expect(result.code).not.toContain('vector-effect="none"');
    expect(result.code).not.toContain('fill="blue"');
    expect(result.code).toContain('marker-end="url(#arrow)"');
  });

  test('只认去除首尾空白后精确等于“否”的标签', () => {
    const input = svg(`
      ${diamond}
      <g marker-end="url(#arrow)">
        <line x1="120" y1="100" x2="120" y2="220"/>
      </g>
      <text x="130" y="130"> 是否 </text>
      <text x="130" y="150">否（重试）</text>
      <text x="130" y="170"> 否 </text>
    `);
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.fixedLabels).toBe(1);
    expect(result.fixedEdges).toBe(1);
    expect(result.code).toContain('<text x="130" y="130"> 是否 </text>');
    expect(result.code).toContain('<text x="130" y="150">否（重试）</text>');
    expect(result.code).toContain('<text x="130" y="170" style="fill: var(--viz-danger)"> 否 </text>');
  });

  test('“否”即使通向普通后续节点，仍按异常分支处理；“是”保持蓝色实线', () => {
    const input = scene('<line x1="120" y1="100" x2="120" y2="220"/>')
      .replace('</svg>', '<rect x="70" y="220" width="100" height="44"/></svg>');
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.fixedEdges).toBe(1);
    expect(result.code).toContain('<text x="220" y="48">是</text>');
    expect(result.code).toContain('<line x1="180" y1="60" x2="300" y2="60"/>');
  });

  test('两个候选判定出边与“否”等距时只改标签，不猜测连线', () => {
    const input = svg(`
      ${diamond}
      <g style="stroke:var(--viz-blue-500)" marker-end="url(#arrow)">
        <line x1="116" y1="98" x2="116" y2="220"/>
        <line x1="124" y1="98" x2="124" y2="220"/>
      </g>
      <text x="118" y="150" text-anchor="middle">否</text>
    `);
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.fixedLabels).toBe(1);
    expect(result.fixedEdges).toBe(0);
    expect(result.code).not.toContain('stroke-dasharray: 4 3');
  });

  test('找不到菱形或唯一出边时仍把精确“否”标红，不误改普通线', () => {
    const input = svg('<line x1="20" y1="80" x2="200" y2="80" marker-end="url(#arrow)"/><text x="80" y="70">否</text>');
    const result = fixWidgetDecisionBranchStyles(input);

    expect(result.fixedLabels).toBe(1);
    expect(result.fixedEdges).toBe(0);
    expect(result.code).toContain('fill: var(--viz-danger)');
    expect(result.code).not.toContain('stroke-dasharray: 4 3');
  });

  test('结果可重复执行，已正确的图不再变化', () => {
    const once = fixWidgetDecisionBranchStyles(scene('<line x1="120" y1="100" x2="120" y2="220"/>'));
    const twice = fixWidgetDecisionBranchStyles(once.code);

    expect(twice.code).toBe(once.code);
    expect(twice.fixedLabels).toBe(0);
    expect(twice.fixedEdges).toBe(0);
  });

  test('数据图和带 transform 的 SVG 保持原样', () => {
    const chart = scene('<line x1="120" y1="100" x2="120" y2="220"/>').replace('<svg ', '<svg data-chart="line" ');
    expect(fixWidgetDecisionBranchStyles(chart)).toEqual({ code: chart, fixedEdges: 0, fixedLabels: 0 });

    const transformed = scene('<line x1="120" y1="100" x2="120" y2="220"/>')
      .replace(diamond, `<g transform="translate(1 0)">${diamond}</g>`);
    expect(fixWidgetDecisionBranchStyles(transformed)).toEqual({ code: transformed, fixedEdges: 0, fixedLabels: 0 });
  });
});
