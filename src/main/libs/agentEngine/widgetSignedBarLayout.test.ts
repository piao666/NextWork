import { readFileSync } from 'node:fs';

import { describe, expect, test, vi } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findAxisScaleIssues, isAxisScaleCheckable } from './widgetAxisScale';
import { AXIS_TICK_TEXT_RE, fixWidgetBarScale, parseDisplayNumber } from './widgetBarScaleFix';
import { fixWidgetSingleAxisBarScale } from './widgetDualAxisFix';
import { WidgetRenderService } from './widgetRenderService';
import { findSignedBarLayoutIssues, fixWidgetSignedBarLayout, SignedBarIssueKind } from './widgetSignedBarLayout';

const FIELD = readFileSync(new URL('./fixtures/widgetSignedBarField.svg', import.meta.url), 'utf8');
const COMMUNICATION = '\u6c9f\u901a';
const TECHNICAL = '\u6280\u672f';
const BUSINESS = '\u4e1a\u52a1';
const EXECUTION = '\u6267\u884c';
const LEARNING = '\u5b66\u4e60';
const attr = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
const barsOf = (svg: string) => [...svg.matchAll(/<rect\b[^>]*\sdata-x="[^"]*"[^>]*>/g)].map(match => {
  const tag = match[0];
  return {
    category: attr(tag, 'data-x'), value: parseDisplayNumber(attr(tag, 'data-y'))!,
    x: Number(attr(tag, 'x')), y: Number(attr(tag, 'y')), w: Number(attr(tag, 'width')), h: Number(attr(tag, 'height')),
  };
});
const fix = (svg = FIELD) => fixWidgetSignedBarLayout(svg).code;

/** Correct signed bars: scale -2..2, zero y=170, 65px/unit. */
const makeChart = (values: number[], ticks = [2, 1, 0, -1, -2]): string => `<svg viewBox="0 0 680 360" data-chart="bar" data-plot="60 40 640 300">
${ticks.map(value => `<line x1="60" x2="640" y1="${170 - value * 65}" y2="${170 - value * 65}"/><text x="52" y="${174 - value * 65}" text-anchor="end">${value > 0 ? '+' : ''}${value}</text>`).join('\n')}
${values.map((value, index) => {
  const x = 140 + index * 100;
  const end = 170 - value * 65;
  return `<rect x="${x - 24}" y="${Math.min(170, end)}" width="48" height="${Math.abs(value) * 65}" data-x="C${index}" data-y="${value}"/>
<text x="${x}" y="${end - 8}" text-anchor="middle">${value}</text>
<text x="${x}" y="322" text-anchor="middle">C${index}</text>`;
}).join('\n')}</svg>`;

describe('signed bar chart field regression', () => {
  test('recognizes signed ticks and prioritizes out-of-range issues despite the issue limit', () => {
    expect(isAxisScaleCheckable(FIELD)).toBe(true);
    expect(findAxisScaleIssues(FIELD)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'data-out-of-axis-range', description: expect.stringContaining(BUSINESS) }),
    ]));
    const issues = findSignedBarLayoutIssues(FIELD);
    for (const kind of [SignedBarIssueKind.CategoryMismatch, SignedBarIssueKind.ZeroMismatch, SignedBarIssueKind.LabelDetached]) {
      expect(issues.some(issue => issue.kind === kind && issue.severe)).toBe(true);
    }
  });

  test('repairs category binding, negative height, zero baseline, axis range and labels together', () => {
    const result = fixWidgetSignedBarLayout(FIELD);
    expect(result.fixed).toBeGreaterThan(0);
    const bars = barsOf(result.code);
    const expected = new Map([[COMMUNICATION, [92, 1]], [TECHNICAL, [212, 1]], [BUSINESS, [332, -2]], [EXECUTION, [452, 0]], [LEARNING, [572, 1]]]);
    expect(bars).toHaveLength(expected.size);
    for (const bar of bars) {
      const [center, value] = expected.get(bar.category)!;
      expect(bar.x + bar.w / 2).toBe(center);
      expect(bar.value).toBe(value);
      expect(bar.h).toBe(Math.abs(value) * 65);
      expect(value < 0 ? bar.y : bar.y + bar.h).toBe(170);
    }
    expect(result.code).toContain('>-2</text>');
    expect(result.code).toContain('data-signed-bar-zero="true"');
    expect(isAxisScaleCheckable(result.code)).toBe(true);
    expect(findAxisScaleIssues(result.code)).toEqual([]);
    expect(validateSvgGeometry(result.code)).toEqual([]);
    expect(fixWidgetSignedBarLayout(result.code)).toEqual({ code: result.code, fixed: 0 });
  });

  test('paints the zero line and value labels after bars so neither gets covered', () => {
    const svg = fix();
    const lastBar = [...svg.matchAll(/<rect\b[^>]*data-x="[^"]*"[^>]*>/g)].pop()!;
    expect(svg.indexOf('data-signed-bar-zero')).toBeGreaterThan(lastBar.index!);
    const labels = [...svg.matchAll(/<text class="val(?:-em)?"[^>]*>[^<]*<\/text>/g)];
    expect(labels).toHaveLength(5);
    expect(labels.every(label => label.index! > lastBar.index!)).toBe(true);
  });

  test('existing positive-only repair passes leave the signed repair intact', () => {
    const repaired = fix();
    expect(fixWidgetBarScale(repaired).code).toBe(repaired);
    expect(fixWidgetSingleAxisBarScale(repaired).code).toBe(repaired);
  });

  test('reports an unverifiable signed axis, not a clean pass', () => {
    const svg = makeChart([1, -2, 0], [1, 0]);
    expect(isAxisScaleCheckable(svg)).toBe(false);
    expect(findAxisScaleIssues(svg)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: SignedBarIssueKind.AxisUncheckable, severe: true }),
    ]));
    expect(fixWidgetSignedBarLayout(svg)).toEqual({ code: svg, fixed: 0 });
  });

  test('supports unicode minus signs in both values and ticks', () => {
    const svg = FIELD.replace(/-2/g, '\u22122').replace(/>-1</g, '>\u22121<');
    expect(isAxisScaleCheckable(svg)).toBe(true);
    const repaired = fix(svg);
    expect(barsOf(repaired).find(bar => bar.category === BUSINESS)?.h).toBe(130);
    expect(findAxisScaleIssues(repaired)).toEqual([]);
  });

  test.each([[1, -2, 0], [-1, -2, 0], [0.5, -0.25, 0]])('correct values %j stay correctly scaled', (...values: number[]) => {
    const svg = makeChart(values);
    expect(findAxisScaleIssues(svg)).toEqual([]);
    const repaired = fix(svg);
    expect(barsOf(repaired)).toEqual(barsOf(svg));
    expect(findAxisScaleIssues(repaired)).toEqual([]);
  });

  test('detects a negative bar with the correct top but incorrect bottom endpoint', () => {
    const svg = makeChart([1, -2, 0]).replace('height="130"', 'height="65"');
    expect(findAxisScaleIssues(svg)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'data-point-off-axis', description: expect.stringContaining('C1') }),
    ]));
    expect(findAxisScaleIssues(fix(svg))).toEqual([]);
  });

  test('detects floating positive and negative bars even when their value endpoint is correct', () => {
    const svg = makeChart([1, -2]).replace('height="65"', 'height="30"')
      .replace('y="170" width="48" height="130"', 'y="200" width="48" height="100"');
    expect(findSignedBarLayoutIssues(svg).filter(issue => issue.kind === SignedBarIssueKind.ZeroMismatch)).toHaveLength(2);
    expect(findAxisScaleIssues(fix(svg))).toEqual([]);
  });

  test('adds missing value labels including a visible zero label', () => {
    const svg = makeChart([1, -2, 0]).replace(/<text x="(?:140|240|340)" y="(?!322)[^"]*"[^>]*>[^<]*<\/text>/g, '');
    expect(findSignedBarLayoutIssues(svg).filter(issue => issue.kind === SignedBarIssueKind.LabelDetached)).toHaveLength(3);
    const repaired = fix(svg);
    expect(repaired).toMatch(/<text[^>]*x="340"[^>]*>0<\/text>/);
    expect(findSignedBarLayoutIssues(repaired)).toEqual([]);
    expect(validateSvgGeometry(repaired)).toEqual([]);
  });

  test('preserves irregular but linear ticks instead of rewriting them at equal intervals', () => {
    const svg = makeChart([1, -2, 0], [2, 0, -1, -2]);
    expect(findAxisScaleIssues(fix(svg))).toEqual([]);
    expect(fix(svg)).toContain('>+2</text>');
  });

  test.each([
    ['positive-only', () => makeChart([1, 2, 0])],
    ['other chart type', () => FIELD.replace('data-chart="bar"', 'data-chart="radar"')],
    ['group transform', () => FIELD.replace('<rect ', '<g transform="translate(0 10)"></g><rect ')],
    ['bar transform', () => FIELD.replace('<rect ', '<rect transform="translate(0 10)" ')],
    ['stacked or duplicate category', () => FIELD.replace(`data-x="${COMMUNICATION}"`, `data-x="${TECHNICAL}"`)],
    ['multiple series', () => FIELD.replace(`data-x="${COMMUNICATION}"`, `data-series="A" data-x="${COMMUNICATION}"`)],
    ['right axis', () => FIELD.replace(`data-x="${COMMUNICATION}"`, `data-axis="right" data-x="${COMMUNICATION}"`)],
    ['ambiguous categories', () => FIELD.replace(`>${BUSINESS}</text>`, `>${COMMUNICATION}</text>`)],
    ['mixed chart', () => FIELD.replace('</svg>', '<circle data-x="A" data-y="1" cx="100" cy="100"/></svg>')],
  ])('does not guess geometry for %s', (_name, create) => {
    const svg = create();
    expect(fixWidgetSignedBarLayout(svg)).toEqual({ code: svg, fixed: 0 });
  });

  test('render service repairs the field SVG without a second model call', async () => {
    const generate = vi.fn().mockResolvedValue(FIELD);
    const service = new WidgetRenderService({
      generate,
      resolveSession: () => ({ sessionId: 'signed-bars', userMessageId: 'm1' }),
      getFallbackModel: () => null,
      getSystemPrompt: () => 'SYSTEM',
    });
    const result = await service.handle({
      sessionKey: 'agent:main:lobsterai:signed-bars', title: 'Candidate vs role baseline',
      widgetCode: 'Please fix this single-series signed bar chart: communication +1, technical +1, business -2, execution 0, learning +1.',
    });
    expect(result.action).toBe('replace');
    if (result.action !== 'replace') throw new Error('Expected a rendered chart');
    expect(findAxisScaleIssues(result.widgetCode)).toEqual([]);
    expect(validateSvgGeometry(result.widgetCode)).toEqual([]);
    expect(barsOf(result.widgetCode).find(bar => bar.category === BUSINESS)?.h).toBe(130);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

describe('signed chart numbers', () => {
  test.each([['+1', 1], ['\u22122', -2], ['-0.25', -0.25], ['+1,200', 1200], ['\u221212.5%', -12.5]])('%s is a tick and a display value', (text, value) => {
    expect(AXIS_TICK_TEXT_RE.test(text)).toBe(true);
    expect(parseDisplayNumber(text)).toBe(value);
  });
});
