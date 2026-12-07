import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findAxisScaleIssues, isAxisScaleCheckable } from './widgetAxisScale';
import { dedupeBars, isDuplicateBar } from './widgetBarDedupe';
import { fixWidgetBarScale } from './widgetBarScaleFix';
import { findBriefEmphasisLabel, fixWidgetChartColors, isOrdinalDisplayValue } from './widgetChartColorFix';
import { fixWidgetSingleAxisBarScale } from './widgetDualAxisFix';
import { checkBriefEmphasisBudget, countBriefEmphasisItems } from './widgetRenderRouting';

/**
 * 2026-11-30 春节旅游现场两张柱状图（cv_aed98ae6 / cv_060f828e），只去掉 desc 与样式组外壳。
 */

/**
 * 「特色目的地订单同比增长」：y 轴 0…60 七档（每档 50px），最大值 70%；延安在底色组与强调组各画一根，
 * 几何完全相同。柱高按「柱高 ÷ 数值」2.11 → 1.23 不等，与刻度都对不上。
 */
const GROWTH = `<svg width="100%" viewBox="0 0 680 400" data-chart="bar" data-plot="60 40 640 340" xmlns="http://www.w3.org/2000/svg">
  <g style="font-family:var(--font-body);font-size:12px;fill:var(--muted)">
    <text x="52" y="340" text-anchor="end" dominant-baseline="central">0</text>
    <text x="52" y="290" text-anchor="end" dominant-baseline="central">10</text>
    <text x="52" y="240" text-anchor="end" dominant-baseline="central">20</text>
    <text x="52" y="190" text-anchor="end" dominant-baseline="central">30</text>
    <text x="52" y="140" text-anchor="end" dominant-baseline="central">40</text>
    <text x="52" y="90" text-anchor="end" dominant-baseline="central">50</text>
    <text x="52" y="40" text-anchor="end" dominant-baseline="central">60</text>
  </g>
  <g style="stroke:var(--border);stroke-width:0.5;stroke-dasharray:4;fill:none">
    <line x1="60" y1="340" x2="640" y2="340"/>
    <line x1="60" y1="290" x2="640" y2="290"/>
    <line x1="60" y1="240" x2="640" y2="240"/>
    <line x1="60" y1="190" x2="640" y2="190"/>
    <line x1="60" y1="140" x2="640" y2="140"/>
    <line x1="60" y1="90" x2="640" y2="90"/>
    <line x1="60" y1="40" x2="640" y2="40"/>
  </g>
  <g style="stroke:var(--muted);stroke-width:1;fill:none">
    <line x1="60" y1="340" x2="640" y2="340"/>
    <line x1="60" y1="40" x2="60" y2="340"/>
  </g>
  <g>
    <rect x="89" y="192" width="36" height="148" rx="5" data-x="延安" data-y="70%" style="fill:red;stroke:none"/>
    <rect x="147" y="219" width="36" height="121" rx="5" data-x="泰安" data-y="65%" style="fill:red;stroke:none"/>
    <rect x="205" y="240" width="36" height="100" rx="5" data-x="普洱" data-y="59%" style="fill:red;stroke:none"/>
    <rect x="263" y="240" width="36" height="100" rx="5" data-x="可克达拉" data-y="59%" style="fill:red;stroke:none"/>
    <rect x="321" y="262" width="36" height="78" rx="5" data-x="文昌" data-y="56%" style="fill:red;stroke:none"/>
    <rect x="379" y="262" width="36" height="78" rx="5" data-x="崇左" data-y="56%" style="fill:red;stroke:none"/>
    <rect x="437" y="268" width="36" height="72" rx="5" data-x="开封" data-y="50%" style="fill:red;stroke:none"/>
    <rect x="495" y="281" width="36" height="59" rx="5" data-x="景德镇" data-y="48%" style="fill:red;stroke:none"/>
    <rect x="553" y="290" width="36" height="50" rx="5" data-x="汕头" data-y="36%" style="fill:red;stroke:none"/>
    <rect x="611" y="300" width="36" height="40" rx="5" data-x="黄山" data-y="32%" style="fill:red;stroke:none"/>
  </g>
  <g>
    <rect x="89" y="192" width="36" height="148" rx="5" data-x="延安" data-y="70%" style="fill:blue;stroke:none"/>
  </g>
  <g style="font-family:var(--font-body);font-size:12px;fill:var(--text-strong)">
    <text x="165" y="211" text-anchor="middle">65%</text>
    <text x="223" y="232" text-anchor="middle">59%</text>
    <text x="281" y="232" text-anchor="middle">59%</text>
    <text x="339" y="254" text-anchor="middle">56%</text>
    <text x="397" y="254" text-anchor="middle">56%</text>
    <text x="455" y="260" text-anchor="middle">50%</text>
    <text x="513" y="273" text-anchor="middle">48%</text>
    <text x="571" y="282" text-anchor="middle">36%</text>
    <text x="629" y="292" text-anchor="middle">32%</text>
    <text x="107" y="184" text-anchor="middle" font-weight="500">70%</text>
  </g>
</svg>`;

const VALUES: Record<string, number> = {
  延安: 70, 泰安: 65, 普洱: 59, 可克达拉: 59, 文昌: 56, 崇左: 56, 开封: 50, 景德镇: 48, 汕头: 36, 黄山: 32,
};

const barsOf = (svg: string) => [...svg.matchAll(/<rect\b[^>]*data-x="([^"]+)"[^>]*>/g)].map((m) => {
  const num = (name: string) => Number(new RegExp(`\\s${name}="([^"]+)"`).exec(m[0])?.[1]);
  return { label: m[1], y: num('y'), h: num('height') };
});

const tickTexts = (svg: string) => [...svg.matchAll(/<text x="52" y="([\d.]+)"[^>]*>([^<]+)<\/text>/g)]
  .map(m => ({ y: Number(m[1]), v: Number(m[2].replace('%', '')) }));

describe('widgetBarDedupe', () => {
  const bar = { label: '延安', series: '', raw: '70%', x: 89, y: 192, w: 36, h: 148 };

  test('同类目、同数值、同几何才算重复；保留最后一份', () => {
    expect(isDuplicateBar(bar, { ...bar })).toBe(true);
    expect(isDuplicateBar(bar, { ...bar, y: 100, h: 240 })).toBe(false); // 堆叠段：y 不同
    expect(isDuplicateBar(bar, { ...bar, x: 130 })).toBe(false); // 分组柱：x 不同
    expect(isDuplicateBar(bar, { ...bar, series: '线上' })).toBe(false);
    const later = { ...bar, tag: 'later' };
    const { kept, duplicates } = dedupeBars([{ ...bar, tag: 'first' }, later]);
    expect(kept).toEqual([later]);
    expect(duplicates.map(d => d.tag)).toEqual(['first']);
  });
});

describe('春节旅游「特色目的地订单同比增长」：重复强调柱 + 轴没画够', () => {
  test('比例尺校验不再把重复强调柱当成堆叠柱整张跳过', () => {
    expect(isAxisScaleCheckable(GROWTH)).toBe(true);
    const kinds = findAxisScaleIssues(GROWTH).map(issue => issue.kind);
    expect(kinds).toContain('data-out-of-axis-range');
  });

  test('widgetBarScaleFix 判据外（最大值超出轴顶）仍原样返回，交给单轴柱状图重算', () => {
    expect(fixWidgetBarScale(GROWTH).fixed).toBe(0);
  });

  test('重写刻度装下 70%，所有柱按同一比例尺重算，两份延安柱始终重合', () => {
    const { code, fixed } = fixWidgetSingleAxisBarScale(GROWTH);
    expect(fixed).toBeGreaterThan(0);

    const ticks = tickTexts(code).sort((a, b) => b.y - a.y);
    expect(ticks[0]).toEqual({ y: 340, v: 0 });
    const top = ticks[ticks.length - 1];
    expect(top.y).toBe(40);
    expect(top.v).toBeGreaterThanOrEqual(70);
    const pxPerUnit = 300 / top.v;

    for (const bar of barsOf(code)) {
      expect(bar.y + bar.h).toBeCloseTo(340, 1);
      expect(bar.h).toBeCloseTo(VALUES[bar.label] * pxPerUnit, 0);
    }
    const yanan = barsOf(code).filter(bar => bar.label === '延安');
    expect(yanan).toHaveLength(2);
    expect(yanan[0]).toEqual(yanan[1]);

    // 修好之后校验通过，且再跑一遍不再改动。
    expect(findAxisScaleIssues(code)).toEqual([]);
    expect(fixWidgetSingleAxisBarScale(code).fixed).toBe(0);
  });

  test('柱顶数值标签跟着柱顶平移', () => {
    const { code } = fixWidgetSingleAxisBarScale(GROWTH);
    const huangshan = barsOf(code).find(bar => bar.label === '黄山')!;
    const label = /<text x="629" y="([\d.]+)"[^>]*>32%<\/text>/.exec(code);
    expect(Number(label?.[1])).toBeCloseTo(huangshan.y - 8, 0);
  });

  test('比例尺正确的单序列柱状图不动', () => {
    const { code } = fixWidgetSingleAxisBarScale(GROWTH);
    expect(fixWidgetSingleAxisBarScale(code)).toEqual({ code, fixed: 0 });
  });
});

/**
 * 「2026年春节综合热门旅游目的地Top10」：data-y 写「第N名」，柱长是 10…1 的倒序得分；
 * 说明书「强调：北京，第1名」。原先改色按「最大值」把「第10名」武汉染成深色。
 */
const TOP10 = `<svg width="100%" viewBox="0 0 648 532" data-chart="bar" data-plot="56 40 620 420" xmlns="http://www.w3.org/2000/svg">
  <g>
    <rect x="56" y="86" width="423" height="22" rx="4" data-x="上海" data-y="第2名" style="fill:red;stroke:none"/>
    <rect x="56" y="124" width="376" height="22" rx="4" data-x="成都" data-y="第3名" style="fill:red;stroke:none"/>
    <rect x="56" y="390" width="47" height="22" rx="4" data-x="武汉" data-y="第10名" style="fill:blue;stroke:none"/>
  </g>
  <rect x="56" y="48" width="470" height="22" rx="4" style="fill:red;stroke:none" data-x="北京" data-y="第1名"/>
</svg>`;
const TOP10_BRIEF = '图型：有序横向排名条形图。\n强调：北京，第1名。\n口径：美团《2026春节消费洞察报告》';

const fillOf = (code: string, label: string): string =>
  /fill:([^;"]+)/.exec(new RegExp(`<rect[^>]*data-x="${label}"[^>]*>`).exec(code)?.[0] ?? '')?.[1]?.trim() ?? '';

describe('春节旅游 Top10：强调色跟说明书走，名次不当数值', () => {
  test('识别名次写法', () => {
    expect(isOrdinalDisplayValue('第10名')).toBe(true);
    expect(isOrdinalDisplayValue(' 第 3 位 ')).toBe(true);
    expect(isOrdinalDisplayValue('TOP1')).toBe(true);
    expect(isOrdinalDisplayValue('No.2')).toBe(true);
    expect(isOrdinalDisplayValue('70%')).toBe(false);
    expect(isOrdinalDisplayValue('5.21万亿')).toBe(false);
  });

  test('从说明书「强调：…」取点名的类目', () => {
    expect(findBriefEmphasisLabel(TOP10_BRIEF, ['上海', '北京', '武汉'])).toBe('北京');
    expect(findBriefEmphasisLabel('强调：延安 70%。', ['延安', '泰安'])).toBe('延安');
    expect(findBriefEmphasisLabel('强调：最大值', ['A', 'B'])).toBeNull();
    expect(findBriefEmphasisLabel('没有强调行', ['A'])).toBeNull();
    expect(findBriefEmphasisLabel(undefined, ['A'])).toBeNull();
    // 先出现的类目优先；同位置取更长的（「北京市」不被「北京」截走）。
    expect(findBriefEmphasisLabel('强调：北京市', ['北京', '北京市'])).toBe('北京市');
  });

  test('说明书点名北京：北京深色，武汉不再被当成最大值', () => {
    const { code } = fixWidgetChartColors(TOP10, TOP10_BRIEF);
    const strong = fillOf(code, '北京');
    expect(strong).toContain('80%');
    for (const other of ['上海', '成都', '武汉']) expect(fillOf(code, other)).toContain('45%');
  });

  test('名次数据且说明书没点名：单序列配色不改', () => {
    expect(fixWidgetChartColors(TOP10)).toEqual({ code: TOP10, fixed: 0 });
  });

  test('量值数据：说明书点名优先于最大值；没点名仍按最大值', () => {
    const named = fixWidgetChartColors(GROWTH, '强调：黄山 32%').code;
    expect(fillOf(named, '黄山')).toContain('80%');
    expect(fillOf(named, '泰安')).toContain('45%');
    const byMax = fixWidgetChartColors(GROWTH).code;
    expect(fillOf(byMax, '泰安')).toContain('45%');
    expect([...byMax.matchAll(/data-x="延安"[^>]*fill:([^;"]+)/g)].every(m => m[1].includes('80%'))).toBe(true);
  });
});

describe('春节旅游「热门旅游城市双榜」：多项强调退回 + 强调层盖住原内容', () => {
  const TWIN_BRIEF = '图型：双栏排名卡片，不使用柱状图，不把名次换算为分值。\n'
    + '强调：两榜共同的头部聚集城市北京、上海、广州、成都、重庆、深圳。';

  test('「强调」列了 6 个城市：数出 6 项并退回', () => {
    expect(countBriefEmphasisItems(TWIN_BRIEF)).toBe(6);
    expect(checkBriefEmphasisBudget(TWIN_BRIEF)).toContain('列了 6 项');
  });

  test('单项强调、两项对比、整句结论都不拦', () => {
    expect(checkBriefEmphasisBudget('强调：北京，第1名。')).toBeNull();
    expect(checkBriefEmphasisBudget('强调：延安 70%。')).toBeNull();
    expect(checkBriefEmphasisBudget('强调：2026年两个指标均创历史新高。')).toBeNull();
    expect(checkBriefEmphasisBudget('强调：线上与线下')).toBeNull();
    expect(checkBriefEmphasisBudget('强调：高速公路日均新能源车辆 34.0%。')).toBeNull();
    expect(checkBriefEmphasisBudget('没有强调行')).toBeNull();
  });

  // 现场 cv_d79831c2 原样（只去掉 desc）：左栏 1–10 名先写好（名次 x=46、城市 x=76），后面的「强调层」
  // 叠了 60×28 实心色块（x=46 / x=194，都在左栏里）+ 居中城市名。色块盖住名次 1、3、4、5、6。
  const TWIN = `<svg width="100%" style="max-width:680px;display:block;margin:0 auto" viewBox="0 0 680 496" role="img" aria-label="2026年春节热门旅游城市双榜：美团旅行TOP10与去哪儿酒店预订TOP10排名对照" xmlns="http://www.w3.org/2000/svg">
<g font-family="var(--font-body)">
<rect x="20" y="20" width="310" height="436" rx="16" fill="color-mix(in srgb, var(--info) 8%, var(--card))" stroke="var(--border-strong)" stroke-width="1"/>
<rect x="350" y="20" width="310" height="436" rx="16" fill="color-mix(in srgb, var(--info) 8%, var(--card))" stroke="var(--border-strong)" stroke-width="1"/>

<text x="40" y="52" font-size="13" font-weight="500" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">美团旅行热门旅游目的地TOP10</text>
<text x="370" y="52" font-size="13" font-weight="500" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">去哪儿酒店预订量热门城市TOP10</text>

<g font-size="13">
<text x="46" y="96" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">1</text>
<text x="76" y="96" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">北京</text>
<text x="46" y="132" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">2</text>
<text x="76" y="132" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">上海</text>
<text x="46" y="168" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">3</text>
<text x="76" y="168" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">成都</text>
<text x="46" y="204" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">4</text>
<text x="76" y="204" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">重庆</text>
<text x="46" y="240" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">5</text>
<text x="76" y="240" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">深圳</text>
<text x="46" y="276" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">6</text>
<text x="76" y="276" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">广州</text>
<text x="46" y="312" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">7</text>
<text x="76" y="312" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">西安</text>
<text x="46" y="348" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">8</text>
<text x="76" y="348" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">杭州</text>
<text x="46" y="384" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">9</text>
<text x="76" y="384" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">南京</text>
<text x="46" y="420" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">10</text>
<text x="76" y="420" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">武汉</text>
</g>

<g font-size="13">
<text x="376" y="96" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">1</text>
<text x="406" y="96" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">北京</text>
<text x="376" y="132" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">2</text>
<text x="406" y="132" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">广州</text>
<text x="376" y="168" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">3</text>
<text x="406" y="168" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">重庆</text>
<text x="376" y="204" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">4</text>
<text x="406" y="204" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">上海</text>
<text x="376" y="240" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">5</text>
<text x="406" y="240" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">深圳</text>
<text x="376" y="276" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">6</text>
<text x="406" y="276" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">成都</text>
<text x="376" y="312" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">7</text>
<text x="406" y="312" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">昆明</text>
<text x="376" y="348" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">8</text>
<text x="406" y="348" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">长沙</text>
<text x="376" y="384" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">9</text>
<text x="406" y="384" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">福州</text>
<text x="376" y="420" fill="var(--muted)" text-anchor="start" dominant-baseline="central" font-family="var(--font-mono)">10</text>
<text x="406" y="420" fill="var(--text-strong)" text-anchor="start" dominant-baseline="central">西安</text>
</g>

<g>
<rect x="46" y="82" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="194" y="82" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="46" y="154" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="194" y="154" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="46" y="190" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="194" y="190" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="46" y="226" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="194" y="226" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="46" y="262" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
<rect x="194" y="262" width="60" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 40%, var(--card))"/>
</g>

<g font-size="13" font-weight="500" fill="var(--text-strong)" text-anchor="middle" dominant-baseline="central">
<text x="76" y="96">北京</text>
<text x="224" y="96">北京</text>
<text x="76" y="168">成都</text>
<text x="224" y="168">重庆</text>
<text x="76" y="204">重庆</text>
<text x="224" y="204">上海</text>
<text x="76" y="240">深圳</text>
<text x="224" y="240">深圳</text>
<text x="76" y="276">广州</text>
<text x="224" y="276">成都</text>
</g>
</g>
</svg>`;

  test('现场原图：报名次数字被后画的色块盖住', () => {
    const issue = validateSvgGeometry(TWIN).find(i => i.kind === 'text-covered-by-later-shape');
    expect(issue?.severe).toBe(true);
    for (const rank of ['「1」', '「3」', '「4」', '「5」', '「6」']) expect(issue?.description).toContain(rank);
    // 2、7–10 名没被盖住；被色块盖住但又在色块上重写的城市名（北京等）不算丢。
    expect(issue?.description).not.toContain('「2」');
    expect(issue?.description).not.toContain('「北京」');
  });

  test('先画底色再写字（正常的行高亮 / 卡片背景）不报', () => {
    const highlighted = `<svg viewBox="0 0 300 120"><rect x="20" y="20" width="260" height="80" fill="var(--card)"/>
<rect x="30" y="30" width="240" height="28" rx="6" fill="color-mix(in srgb, var(--accent-fill) 20%, var(--card))"/>
<text x="46" y="44" dominant-baseline="central" font-size="13">1</text>
<text x="76" y="44" dominant-baseline="central" font-size="13" font-weight="600">北京</text></svg>`;
    expect(validateSvgGeometry(highlighted).map(i => i.kind)).not.toContain('text-covered-by-later-shape');
  });

  test('半透明 / 无填充的后画矩形、数据柱不算遮挡', () => {
    const svg = (rect: string) => `<svg viewBox="0 0 300 120"><text x="46" y="44" dominant-baseline="central" font-size="13">1</text>${rect}</svg>`;
    for (const rect of [
      '<rect x="30" y="30" width="60" height="28" fill="none" stroke="red"/>',
      '<rect x="30" y="30" width="60" height="28" fill="red" fill-opacity="0.15"/>',
      '<rect x="30" y="30" width="60" height="28" fill="red" data-x="A" data-y="1"/>',
    ]) expect(validateSvgGeometry(svg(rect)).map(i => i.kind)).not.toContain('text-covered-by-later-shape');
  });
});
