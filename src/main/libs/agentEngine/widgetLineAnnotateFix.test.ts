import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { fixWidgetLineAxisScale } from './widgetDualAxisFix';
import { findBriefSeries, fixWidgetLineAnnotations } from './widgetLineAnnotateFix';
import { SCORE_FIELD_BRIEF, SCORE_FIELD_SVG } from './widgetScoreField.test.helpers';

const cxOf = (svg: string): number[] =>
  [...svg.matchAll(/<circle cx="([\d.-]+)"[^>]*data-x=/g)].map(match => Number(match[1]));

describe('findBriefSeries', () => {
  test('现场说明书：取出 8 个评分，原样保留写法', () => {
    expect(findBriefSeries(SCORE_FIELD_BRIEF, 8, [1, 2, 3, 4, 5, 6, 7, 8]))
      .toEqual(['6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6', '6.7']);
  });

  test('个数对不上：不取', () => {
    expect(findBriefSeries(SCORE_FIELD_BRIEF, 7, [])).toBeNull();
  });

  test('两串个数相同、数值不同：认不准，不取', () => {
    expect(findBriefSeries('客单价 78、82、79、85；订单量 120、118、132、150', 4, [])).toBeNull();
  });

  test('同一串写了两遍：算一串', () => {
    expect(findBriefSeries('数据 3.1、3.2、3.3。再强调：3.1、3.2、3.3', 3, [])).toEqual(['3.1', '3.2', '3.3']);
  });

  test('x 轴标签本身的数字串（1、2、3、4 月）不当数据', () => {
    expect(findBriefSeries('x 轴 1、2、3、4 月；转化率 3.1%、3.5%、2.9%、4.0%', 4, [1, 2, 3, 4]))
      .toEqual(['3.1%', '3.5%', '2.9%', '4.0%']);
  });
});

describe('fixWidgetLineAnnotations', () => {
  test('现场 cv_988：补 data-x / data-y，第 8 天不再挤在右沿，类目等距排开', () => {
    const { code, fixed } = fixWidgetLineAnnotations(SCORE_FIELD_SVG, SCORE_FIELD_BRIEF);
    expect(fixed).toBe(8);
    expect(code).toContain('data-x="第1天" data-y="6.0"');
    expect(code).toContain('data-x="第8天" data-y="6.7"');
    // 带宽 (640 − 60) / 8 = 72.5：第 i 天在 60 + 72.5 × (i + 0.5)。
    const xs = cxOf(code);
    expect(xs).toEqual([96.3, 168.8, 241.3, 313.8, 386.3, 458.8, 531.3, 603.8]);
    expect(code).toContain('<text x="603.8" y="296">第8天</text>');
    expect(code).toContain('points="96.3,280 168.8,232 241.3,184 313.8,136 386.3,88 458.8,40 531.3,0 603.8,-40"');
  });

  test('现场 cv_988 接上折线轴校正：刻度补到能装下 6.7，点全部回到绘图区，几何校验零 severe', () => {
    const annotated = fixWidgetLineAnnotations(SCORE_FIELD_SVG, SCORE_FIELD_BRIEF).code;
    const { code, fixed } = fixWidgetLineAxisScale(annotated);
    expect(fixed).toBeGreaterThan(0);
    const cys = [...code.matchAll(/<circle cx="[\d.]+" cy="([\d.-]+)"[^>]*data-x=/g)].map(match => Number(match[1]));
    expect(cys).toHaveLength(8);
    expect(cys.every(cy => cy >= 40 && cy <= 280)).toBe(true);
    // 点高逐天上升、折线顶点跟着点走。
    expect(cys.every((cy, i) => i === 0 || cy < cys[i - 1])).toBe(true);
    expect(code).not.toMatch(/points="[^"]*,-/);
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });

  test('说明书里找不到对应数据串：原样返回（交给几何校验打回重画）', () => {
    expect(fixWidgetLineAnnotations(SCORE_FIELD_SVG, '画一张评分趋势图')).toEqual({ code: SCORE_FIELD_SVG, fixed: 0 });
  });

  test('点高低与数值顺序对不上（说明书数据不是这张图的）：原样返回', () => {
    const brief = '数据点：6.7、6.6、6.5、6.4、6.3、6.2、6.1、6.0';
    expect(fixWidgetLineAnnotations(SCORE_FIELD_SVG, brief).fixed).toBe(0);
  });

  test('不是折线图：不动', () => {
    const svg = SCORE_FIELD_SVG.replace('data-chart="line"', 'data-chart="bar"');
    expect(fixWidgetLineAnnotations(svg, SCORE_FIELD_BRIEF).fixed).toBe(0);
  });

  test('没写 data-plot：不动', () => {
    const svg = SCORE_FIELD_SVG.replace(' data-plot="60 40 640 280"', '');
    expect(fixWidgetLineAnnotations(svg, SCORE_FIELD_BRIEF).fixed).toBe(0);
  });

  test('x 轴标签个数与点数对不上：不动', () => {
    const svg = SCORE_FIELD_SVG.replace('<text x="640" y="296">第8天</text>', '');
    expect(fixWidgetLineAnnotations(svg, SCORE_FIELD_BRIEF).fixed).toBe(0);
  });

  test('两条数据折线（多系列）：不动', () => {
    const svg = SCORE_FIELD_SVG.replace('</svg>',
      '<polyline points="101,270 184,260"/><circle cx="101" cy="270" r="3"/><circle cx="184" cy="260" r="3"/></svg>');
    expect(fixWidgetLineAnnotations(svg, SCORE_FIELD_BRIEF).fixed).toBe(0);
  });

  test('已全部标注、间距均匀、都在绘图区内：不动', () => {
    const svg = '<svg viewBox="0 0 400 300" data-chart="line" data-plot="40 20 380 240">'
      + '<polyline points="80,200 200,150 320,60"/>'
      + '<circle cx="80" cy="200" r="3" data-x="1月" data-y="1"/>'
      + '<circle cx="200" cy="150" r="3" data-x="2月" data-y="2"/>'
      + '<circle cx="320" cy="60" r="3" data-x="3月" data-y="3"/>'
      + '<text x="80" y="256">1月</text><text x="200" y="256">2月</text><text x="320" y="256">3月</text></svg>';
    expect(fixWidgetLineAnnotations(svg, '1、2、3').fixed).toBe(0);
  });

  test('已全部标注、末点被压到右沿（间距 90/90/40）：只做横向重排，不改标注', () => {
    const svg = '<svg viewBox="0 0 400 300" data-chart="line" data-plot="40 20 380 240">'
      + '<polyline points="80,200 170,150 260,100 300,60"/>'
      + '<circle cx="80" cy="200" r="3" data-x="1月" data-y="1"/>'
      + '<circle cx="170" cy="150" r="3" data-x="2月" data-y="2"/>'
      + '<circle cx="260" cy="100" r="3" data-x="3月" data-y="3"/>'
      + '<circle cx="300" cy="60" r="3" data-x="4月" data-y="4"/>'
      + '<text x="80" y="256">1月</text><text x="170" y="256">2月</text><text x="260" y="256">3月</text><text x="300" y="256">4月</text></svg>';
    const { code, fixed } = fixWidgetLineAnnotations(svg, '');
    expect(fixed).toBe(4);
    // 带宽 (380 − 40) / 4 = 85。
    expect(code).toContain('points="82.5,200 167.5,150 252.5,100 337.5,60"');
    expect(code).toContain('<text x="337.5" y="256">4月</text>');
    expect(code.match(/data-y=/g)).toHaveLength(4);
  });

  test('只有部分点写了标注：认不准哪里漏了，不动', () => {
    const svg = SCORE_FIELD_SVG.replace('<circle cx="101" cy="280" r="3"/>', '<circle cx="101" cy="280" r="3" data-x="第1天" data-y="6.0"/>');
    expect(fixWidgetLineAnnotations(svg, SCORE_FIELD_BRIEF).fixed).toBe(0);
  });
});
