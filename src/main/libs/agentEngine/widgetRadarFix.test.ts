import { describe, expect, test } from 'vitest';

import { canvasAlphaColor,CanvasRadarPalette } from '../../../shared/canvas/constants';
import { fixWidgetRadar } from './widgetRadarFix';

/**
 * 2026-11-30 诊断包 bd352e19「PDF 工具对比雷达图」最后一版（cv_d362…，deepseek-v4-pro 出图）原样搬过来：
 *   - 四个系列多边形都是 `color-mix(… 12%, var(--card))` 不透明浅色，互相盖住；
 *   - 绿色（图例 WPS）画的是 Adobe 的分值，红色（图例 Adobe）画的是 Foxit 的分值、与蓝色完全重合。
 */
const FINAL_DRAFT = `<svg viewBox="0 0 680 530" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="四款工具评分雷达图" style="max-width:680px;display:block;margin:0 auto">
<g fill="none" stroke="var(--border, #e8e4dc)" stroke-width="1" vector-effect="non-scaling-stroke">
<polygon points="340,95 490,245 340,395 190,245"/>
<polygon points="340,125 460,245 340,365 220,245"/>
<polygon points="340,155 430,245 340,335 250,245"/>
<polygon points="340,185 400,245 340,305 280,245"/>
<polygon points="340,215 370,245 340,275 310,245"/>
</g>
<g fill="none" stroke="var(--muted, #6e6960)" stroke-width="1" vector-effect="non-scaling-stroke">
<line x1="340" y1="95" x2="340" y2="395"/>
<line x1="190" y1="245" x2="490" y2="245"/>
</g>
<text x="340" y="76" text-anchor="middle" font-size="15" font-weight="500" fill="var(--text-strong, #1a1a1a)" dominant-baseline="central">价格</text>
<text x="512" y="245" text-anchor="start" dominant-baseline="central" font-size="15" font-weight="500" fill="var(--text-strong, #1a1a1a)">功能</text>
<text x="340" y="418" text-anchor="middle" font-size="15" font-weight="500" fill="var(--text-strong, #1a1a1a)" dominant-baseline="central">导出速度</text>
<text x="168" y="245" text-anchor="end" dominant-baseline="central" font-size="15" font-weight="500" fill="var(--text-strong, #1a1a1a)">广告少</text>
<polygon points="340,200 482.5,245 340,365 190,245" fill="color-mix(in srgb, #22c55e 12%, var(--card))" stroke="#22c55e" stroke-width="2" vector-effect="non-scaling-stroke"/>
<polygon points="340,155 460,245 340,350 220,245" fill="color-mix(in srgb, #ef4444 12%, var(--card))" stroke="#ef4444" stroke-width="2" vector-effect="non-scaling-stroke"/>
<polygon points="340,170 430,245 340,342.5 235,245" fill="color-mix(in srgb, #f59e0b 12%, var(--card))" stroke="#f59e0b" stroke-width="2" vector-effect="non-scaling-stroke"/>
<polygon points="340,155 460,245 340,350 220,245" fill="color-mix(in srgb, #3b82f6 22%, var(--card))" stroke="#3b82f6" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
<g>
<circle cx="340" cy="200" r="3.5" fill="#22c55e"/>
<circle cx="482.5" cy="245" r="3.5" fill="#22c55e"/>
<circle cx="340" cy="365" r="3.5" fill="#22c55e"/>
<circle cx="190" cy="245" r="3.5" fill="#22c55e"/>
<circle cx="340" cy="155" r="3.5" fill="#ef4444"/>
<circle cx="460" cy="245" r="3.5" fill="#ef4444"/>
<circle cx="340" cy="350" r="3.5" fill="#ef4444"/>
<circle cx="220" cy="245" r="3.5" fill="#ef4444"/>
<circle cx="340" cy="170" r="3.5" fill="#f59e0b"/>
<circle cx="430" cy="245" r="3.5" fill="#f59e0b"/>
<circle cx="340" cy="342.5" r="3.5" fill="#f59e0b"/>
<circle cx="235" cy="245" r="3.5" fill="#f59e0b"/>
<circle cx="340" cy="155" r="4.5" fill="#3b82f6"/>
<circle cx="460" cy="245" r="4.5" fill="#3b82f6"/>
<circle cx="340" cy="350" r="4.5" fill="#3b82f6"/>
<circle cx="220" cy="245" r="4.5" fill="#3b82f6"/>
</g>
<g font-size="14" fill="var(--text-strong, #1a1a1a)">
<rect x="40" y="468" width="14" height="14" rx="3" fill="#ef4444"/>
<text x="62" y="475" dominant-baseline="central" font-size="14" font-weight="500">Adobe Acrobat Pro</text>
<rect x="230" y="468" width="14" height="14" rx="3" fill="#3b82f6"/>
<text x="252" y="475" dominant-baseline="central" font-size="14" font-weight="500">Foxit PDF Editor</text>
<rect x="414" y="468" width="14" height="14" rx="3" fill="#22c55e"/>
<text x="436" y="475" dominant-baseline="central" font-size="14" font-weight="500">WPS Office PDF</text>
<rect x="40" y="498" width="14" height="14" rx="3" fill="#f59e0b"/>
<text x="62" y="505" dominant-baseline="central" font-size="14" font-weight="500">Smallpdf</text>
</g>
</svg>`;

/** 现场那一轮的说明书（主模型写给出图模型的原文）。 */
const BRIEF = [
  '修改上一张图: 是',
  '用户明确不满: 是',
  '问题：4 款 PDF 工具在价格、功能、导出速度、广告少四个维度的对比',
  '图型：雷达图',
  '骨架内容：',
  '- 四个维度轴（四个轴均从中心向外取值 0 到 10，分越高越好）：价格、功能、导出速度、广告少',
  '- 四条数据多边形：Adobe Acrobat Pro（价格 3、功能 9.5、导出速度 8、广告少 10）、Foxit PDF Editor（价格 6、功能 8、导出速度 7、广告少 8）、WPS Office PDF（价格 8、功能 6.5、导出速度 5、广告少 4）、Smallpdf（价格 5、功能 6、导出速度 6.5、广告少 7）',
  '强调：Foxit PDF Editor 综合最均衡',
  '图例只写工具名称，每条一个颜色，不写评分数字',
].join('\n');

const seriesPolygons = (svg: string) => [...svg.matchAll(/<polygon\b[^>]*stroke:(#[0-9a-f]{6})[^>]*>|<polygon\b[^>]*stroke="(#[0-9a-f]{6})"[^>]*>/gi)]
  .map(match => ({ tag: match[0], color: (match[1] ?? match[2]).toLowerCase() }));

const pointsOf = (tag: string): string => /points="([^"]*)"/.exec(tag)?.[1] ?? '';

describe('fixWidgetRadar', () => {
  test('现场最后一版：填充改成半透明、按说明书把画反的系列改回来、面积大的先画', () => {
    const result = fixWidgetRadar(FINAL_DRAFT, BRIEF);
    expect(result.fixed).toBeGreaterThan(0);
    expect(result.dataFixed).toBe(2);
    expect(result.code).toContain('<svg data-chart="radar"');

    const polys = seriesPolygons(result.code);
    expect(polys.map(p => p.color)).toEqual(['#ef4444', '#f59e0b', '#22c55e', '#3b82f6']);
    const byColor = Object.fromEntries(polys.map(p => [p.color, p.tag]));
    // 半径 150 / 满分 10 = 15px/分；辐条顺序：上（价格）、右（功能）、下（导出速度）、左（广告少）。
    expect(pointsOf(byColor['#ef4444'])).toBe('340,200 482.5,245 340,365 190,245'); // Adobe 3 / 9.5 / 8 / 10
    expect(pointsOf(byColor['#22c55e'])).toBe('340,125 437.5,245 340,320 280,245'); // WPS 8 / 6.5 / 5 / 4
    expect(pointsOf(byColor['#3b82f6'])).toBe('340,155 460,245 340,350 220,245'); // Foxit 原样
    expect(pointsOf(byColor['#f59e0b'])).toBe('340,170 430,245 340,342.5 235,245'); // Smallpdf 原样

    for (const poly of polys) {
      expect(poly.tag).not.toContain('var(--card)');
      const pct = poly.color === '#3b82f6' ? CanvasRadarPalette.EmphasisFillMixPct : CanvasRadarPalette.FillMixPct;
      expect(poly.tag).toContain(`fill:${canvasAlphaColor(poly.color, pct)}`);
    }

    // 数据点跟着多边形挪：绿点落在 WPS 的顶点上，红点落在 Adobe 的顶点上。
    expect(result.code).toContain('<circle cx="340" cy="125" r="3.5" fill="#22c55e"/>');
    expect(result.code).toContain('<circle cx="280" cy="245" r="3.5" fill="#22c55e"/>');
    expect(result.code).toContain('<circle cx="190" cy="245" r="3.5" fill="#ef4444"/>');
    expect(result.code).not.toContain('<circle cx="340" cy="155" r="3.5" fill="#ef4444"/>');
  });

  test('没有说明书时只改填充与画序，不动点位', () => {
    const result = fixWidgetRadar(FINAL_DRAFT);
    expect(result.dataFixed).toBe(0);
    const polys = seriesPolygons(result.code);
    expect(pointsOf(polys.find(p => p.color === '#22c55e')?.tag ?? '')).toBe('340,200 482.5,245 340,365 190,245');
    expect(polys.every(p => p.tag.includes('transparent'))).toBe(true);
    expect(polys[polys.length - 1].color).toBe('#3b82f6');
  });

  test('用户点名改颜色（keepFill）时不改填充，仍修数据', () => {
    const result = fixWidgetRadar(FINAL_DRAFT, BRIEF, { keepFill: true });
    expect(result.dataFixed).toBe(2);
    const green = seriesPolygons(result.code).find(p => p.color === '#22c55e')?.tag ?? '';
    expect(green).toContain('color-mix(in srgb, #22c55e 12%, var(--card))');
  });

  test('漏画的系列按说明书补上多边形与数据点', () => {
    const missing = FINAL_DRAFT
      .replace(/<polygon points="340,200[^>]*>\n/, '')
      .replace(/<circle [^>]*fill="#22c55e"\/>\n/g, '');
    const result = fixWidgetRadar(missing, BRIEF);
    expect(result.dataFixed).toBe(2); // 补 WPS（绿）+ 改红色
    const green = seriesPolygons(result.code).find(p => p.color === '#22c55e')?.tag ?? '';
    expect(pointsOf(green)).toBe('340,125 437.5,245 340,320 280,245');
    expect(result.code).toContain('<circle cx="340" cy="125" r="3.5" style="fill:#22c55e"/>');
  });

  test('第一版（网格写在 translate 的 <g> 里、rgba 0.08 填充）只改填充', () => {
    const first = `<svg viewBox="0 0 700 500" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(350,230)">
<polygon points="0,-160 160,0 0,160 -160,0" fill="none" stroke="var(--border, #e0e0e0)" stroke-width="0.5"/>
<polygon points="0,-120 120,0 0,120 -120,0" fill="none" stroke="var(--border, #e0e0e0)" stroke-width="0.5"/>
</g>
<polygon points="350,70 510,230 350,390 190,230" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="2"/>
<polygon points="350,134 478,230 350,342 222,230" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="2"/>
</svg>`;
    const result = fixWidgetRadar(first, BRIEF);
    expect(result.dataFixed).toBe(0);
    expect(result.code).toContain(`fill:${canvasAlphaColor('#ef4444', CanvasRadarPalette.FillMixPct)}`);
    expect(result.code).toContain('points="350,70 510,230 350,390 190,230"');
  });

  test('流程图（菱形判定节点）不当成雷达图', () => {
    const flow = `<svg viewBox="0 0 680 200" xmlns="http://www.w3.org/2000/svg">
<g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
<polygon points="268,20 320,52 268,84 216,52"/>
<polygon points="414,20 466,52 414,84 362,52"/>
</g>
<polygon points="100,20 152,52 100,84 48,52" fill="#fde68a" stroke="#f59e0b"/>
</svg>`;
    expect(fixWidgetRadar(flow, BRIEF)).toEqual({ code: flow, fixed: 0, dataFixed: 0 });
  });

  test('雷达图被误标成 line 时仍按几何认出来并改正标注', () => {
    // 出图模型把雷达图根节点写成 data-chart="line"：宿主的悬浮会按折线图画直角准线，
    // 就在这里按网格 + 系列多边形的几何把它改回 radar（认不准时不动）。
    const mislabeled = FINAL_DRAFT.replace('<svg ', '<svg data-chart="line" ');
    const result = fixWidgetRadar(mislabeled, BRIEF);
    expect(result.fixed).toBeGreaterThan(0);
    expect(result.code).toContain('<svg data-chart="radar"');
    expect(result.code).not.toContain('data-chart="line"');
    expect(seriesPolygons(result.code).every(p => p.tag.includes('transparent'))).toBe(true);
  });

  test('折线图的面积多边形不当成雷达图（没有正多边形网格）', () => {
    const line = `<svg viewBox="0 0 680 300" data-chart="line" xmlns="http://www.w3.org/2000/svg">
<polygon points="100,200 300,80 500,160 620,60" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.5"/>
<circle cx="100" cy="200" r="3" data-x="1月" data-y="3"/>
<circle cx="300" cy="80" r="3" data-x="2月" data-y="8"/>
<circle cx="500" cy="160" r="3" data-x="3月" data-y="5"/>
<circle cx="620" cy="60" r="3" data-x="4月" data-y="9"/>
</svg>`;
    expect(fixWidgetRadar(line, BRIEF)).toEqual({ code: line, fixed: 0, dataFixed: 0 });
  });

  test('饼图 / 环形图即使带 data-chart 也不被雷达逻辑改动', () => {
    const pie = `<svg viewBox="0 0 680 300" data-chart="pie" xmlns="http://www.w3.org/2000/svg">
<circle cx="340" cy="150" r="80" fill="none" stroke="#3b82f6" stroke-width="40" stroke-dasharray="251 251" data-x="A" data-y="50" data-pct="50%"/>
</svg>`;
    expect(fixWidgetRadar(pie, BRIEF)).toEqual({ code: pie, fixed: 0, dataFixed: 0 });
  });
});
