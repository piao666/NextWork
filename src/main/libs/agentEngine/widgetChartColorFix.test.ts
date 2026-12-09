import { describe, expect, test } from 'vitest';

import { CanvasChartPalette, canvasMixColor } from '../../../shared/canvas/constants';
import { carryOverChartColors, fixWidgetChartColors } from './widgetChartColorFix';

const ACCENT = 'var(--accent-fill)';
const STRONG = canvasMixColor('--accent-fill', CanvasChartPalette.BarEmphasisMixPct);
const SOFT = canvasMixColor('--accent-fill', CanvasChartPalette.BarBaseMixPct);

/** 元素的颜色：style 声明优先，其次属性（颜色本来就对的元素不改写，仍是属性写法）。 */
const paintOf = (code: string, selector: RegExp, prop: 'fill' | 'stroke'): string | null => {
  const tag = selector.exec(code)?.[0] ?? '';
  return new RegExp(`${prop}:([^;"]+)`).exec(tag)?.[1]?.trim()
    ?? new RegExp(`\\s${prop}="([^"]*)"`).exec(tag)?.[1]
    ?? null;
};

describe('fixWidgetChartColors 饼图（2026-11-24 会话 aec4bc43：A、C 同为主色）', () => {
  // 现场原样：三段 stroke 依次 accent-fill / ok / accent-fill，图例色块同样。
  const scene = `<svg viewBox="0 0 520 360" data-chart="pie">
  <g transform="rotate(-90 260 150)">
    <circle cx="260" cy="150" r="100" fill="none" stroke="var(--accent-fill)" stroke-width="44" stroke-dasharray="207.4 628.3" stroke-dashoffset="0" data-x="产品A" data-y="100件" data-pct="33.3%"/>
    <circle cx="260" cy="150" r="100" fill="none" stroke="var(--ok)" stroke-width="44" stroke-dasharray="165.5 628.3" stroke-dashoffset="-209.4" data-x="产品B" data-y="80件" data-pct="26.7%"/>
    <circle cx="260" cy="150" r="100" fill="none" stroke="var(--accent-fill)" stroke-width="44" stroke-dasharray="249.3 628.3" stroke-dashoffset="-376.9" data-x="产品C" data-y="120件" data-pct="40.0%"/>
  </g>
  <g style="font-family:var(--font-body);font-size:12px">
    <rect x="96" y="288" width="12" height="12" rx="2" style="fill:var(--accent-fill)"/>
    <text x="114" y="298" dominant-baseline="central" style="fill:var(--text)">产品A 100件</text>
    <rect x="220" y="288" width="12" height="12" rx="2" style="fill:var(--ok)"/>
    <text x="238" y="298" dominant-baseline="central" style="fill:var(--text)">产品B 80件</text>
    <rect x="344" y="288" width="12" height="12" rx="2" style="fill:var(--accent-fill)"/>
    <text x="362" y="298" dominant-baseline="central" style="fill:var(--text)">产品C 120件</text>
  </g>
</svg>`;

  test('段按固定色序重写，C 改为 --warn，图例色块跟着改', () => {
    const { code, fixed } = fixWidgetChartColors(scene);
    expect(fixed).toBe(2); // C 段 + C 图例；A、B 本来就对
    expect(paintOf(code, /<circle[^>]*data-x="产品A"[^>]*>/, 'stroke')).toBe(ACCENT);
    expect(paintOf(code, /<circle[^>]*data-x="产品B"[^>]*>/, 'stroke')).toBe('var(--ok)');
    expect(paintOf(code, /<circle[^>]*data-x="产品C"[^>]*>/, 'stroke')).toBe('var(--warn)');
    expect(paintOf(code, /<rect x="344"[^>]*>/, 'fill')).toBe('var(--warn)');
    // 原 stroke 属性删掉，不留两份冲突的颜色
    expect(/<circle[^>]*data-x="产品C"[^>]*>/.exec(code)?.[0]).not.toContain('stroke="var(--accent-fill)"');
    // 其他属性不动
    expect(code).toContain('stroke-dasharray="249.3 628.3"');
  });

  test('超过 5 段：第 6 段起取 55% 浅色，首尾不同色', () => {
    const segs = Array.from({ length: 6 }, (_, i) =>
      `<circle cx="100" cy="100" r="50" fill="none" stroke="red" stroke-dasharray="10 314" data-x="S${i}" data-y="${i}"/>`).join('');
    const { code } = fixWidgetChartColors(`<svg data-chart="pie">${segs}</svg>`);
    expect(paintOf(code, /<circle[^>]*data-x="S5"[^>]*>/, 'stroke'))
      .toBe(canvasMixColor('--accent-fill', CanvasChartPalette.RepeatMixPct));
    expect(paintOf(code, /<circle[^>]*data-x="S4"[^>]*>/, 'stroke')).toBe('var(--muted)');
  });

  test('颜色本来就对：原样返回', () => {
    const fixedOnce = fixWidgetChartColors(scene).code;
    expect(fixWidgetChartColors(fixedOnce)).toEqual({ code: fixedOnce, fixed: 0 });
  });
});

describe('fixWidgetChartColors 单序列柱状图（2026-11-24 测试包：四根柱混进一根灰色）', () => {
  const bars = (fills: string[], values = [10, 18, 15, 24]) => `<svg viewBox="0 0 520 340" data-chart="bar">
    ${values.map((v, i) => `<rect x="${100 + i * 100}" y="${280 - v * 8}" width="60" height="${v * 8}" rx="5" data-x="Q${i + 1}" data-y="${v} 万件" style="fill:${fills[i]};stroke:var(--muted);stroke-width:1"/>`).join('\n')}
    <text x="130" y="296">Q1</text>
  </svg>`;

  test('普通柱提高可见度，但与最大值保留至少 20 个百分点的层级', () => {
    expect(CanvasChartPalette.BarBaseMixPct).toBeGreaterThanOrEqual(60);
    expect(CanvasChartPalette.BarEmphasisMixPct - CanvasChartPalette.BarBaseMixPct).toBeGreaterThanOrEqual(20);
  });

  test('最大值 80% 主色，其余 60% 中间色；灰色柱被纠正、描边去掉', () => {
    const { code, fixed } = fixWidgetChartColors(bars([SOFT, SOFT, 'var(--muted)', ACCENT]));
    expect(fixed).toBe(4); // 四根都有描边要去掉
    expect(paintOf(code, /<rect[^>]*data-x="Q3"[^>]*>/, 'fill')).toBe(SOFT);
    expect(paintOf(code, /<rect[^>]*data-x="Q4"[^>]*>/, 'fill')).toBe(STRONG);
    expect(paintOf(code, /<rect[^>]*data-x="Q1"[^>]*>/, 'stroke')).toBe('none');
    expect(code).not.toContain('var(--muted)');
    // 强调色不是实色主色
    expect(code).not.toMatch(/fill:var\(--accent-fill\)/);
    // 柱几何不动
    expect(code).toContain('height="192"');
  });

  test('最大值并列：两根都用强调色', () => {
    const { code } = fixWidgetChartColors(bars([SOFT, SOFT, SOFT, SOFT], [24, 18, 24, 10]));
    expect(paintOf(code, /<rect[^>]*data-x="Q1"[^>]*>/, 'fill')).toBe(STRONG);
    expect(paintOf(code, /<rect[^>]*data-x="Q3"[^>]*>/, 'fill')).toBe(STRONG);
    expect(paintOf(code, /<rect[^>]*data-x="Q2"[^>]*>/, 'fill')).toBe(SOFT);
  });

  test('data-y 解析不出数值：不动', () => {
    const svg = '<svg data-chart="bar"><rect x="1" y="1" width="10" height="10" data-x="A" data-y="很多" style="fill:red"/></svg>';
    expect(fixWidgetChartColors(svg)).toEqual({ code: svg, fixed: 0 });
  });
});

describe('fixWidgetChartColors 多序列柱状图与不处理的图', () => {
  test('按 data-series 首次出现顺序取色，图例跟着改', () => {
    const svg = `<svg data-chart="bar">
      <rect x="100" y="100" width="20" height="100" data-x="Q1" data-y="10" data-series="线上" fill="red"/>
      <rect x="122" y="120" width="20" height="80" data-x="Q1" data-y="8" data-series="线下" fill="red"/>
      <rect x="200" y="90" width="20" height="110" data-x="Q2" data-y="11" data-series="线上" fill="red"/>
      <rect x="222" y="110" width="20" height="90" data-x="Q2" data-y="9" data-series="线下" fill="red"/>
      <circle cx="306" cy="20" r="5" fill="red"/><text x="316" y="24">线下</text>
    </svg>`;
    const { code } = fixWidgetChartColors(svg);
    expect(paintOf(code, /<rect x="100"[^>]*>/, 'fill')).toBe(ACCENT);
    expect(paintOf(code, /<rect x="222"[^>]*>/, 'fill')).toBe('var(--ok)');
    expect(paintOf(code, /<circle[^>]*>/, 'fill')).toBe('var(--ok)');
    expect(code).not.toContain('fill="red"');
  });

  test('折线图、无 data-chart 的图原样返回', () => {
    const line = '<svg data-chart="line"><circle cx="1" cy="1" r="3" data-x="A" data-y="1" fill="red"/></svg>';
    const plain = '<svg><rect x="0" y="0" width="10" height="10" fill="red"/></svg>';
    expect(fixWidgetChartColors(line)).toEqual({ code: line, fixed: 0 });
    expect(fixWidgetChartColors(plain)).toEqual({ code: plain, fixed: 0 });
  });
});

describe('carryOverChartColors（2026-11-25 改数据后丢了用户加深的柱色）', () => {
  const DEEP_A = 'color-mix(in srgb, var(--accent-fill) 92%, var(--text-strong))';
  const DEEP_B = 'color-mix(in srgb, var(--accent-fill) 65%, var(--text-strong))';
  const bar = (fillA: string, fillB: string, extra = '', kind = 'bar') => `<svg data-chart="${kind}">`
    + `<rect x="10" y="10" width="20" height="90" style="fill:${fillA};stroke:none" data-x="产品 A" data-y="100"/>`
    + `<rect x="40" y="20" width="20" height="80" style="fill:${fillB};stroke:none" data-x="产品 B" data-y="95"/>`
    + `${extra}</svg>`;

  test('按 data-x 把上一版颜色带到新一版', () => {
    const { code, fixed } = carryOverChartColors(bar(DEEP_A, DEEP_B), bar(STRONG, SOFT));
    expect(fixed).toBe(2);
    expect(paintOf(code, /<rect[^>]*产品 A[^>]*>/, 'fill')).toBe(DEEP_A);
    expect(paintOf(code, /<rect[^>]*产品 B[^>]*>/, 'fill')).toBe(DEEP_B);
  });

  test('新增的类目不动；颜色已一致时原样返回', () => {
    const extra = `<rect x="70" y="30" width="20" height="70" style="fill:${SOFT}" data-x="产品 C" data-y="70"/>`;
    const { code } = carryOverChartColors(bar(DEEP_A, DEEP_B), bar(STRONG, SOFT, extra));
    expect(paintOf(code, /<rect[^>]*产品 C[^>]*>/, 'fill')).toBe(SOFT);
    const same = bar(DEEP_A, DEEP_B);
    expect(carryOverChartColors(same, same)).toEqual({ code: same, fixed: 0 });
  });

  test('图型不同不搬', () => {
    const next = bar(STRONG, SOFT, '', 'line');
    expect(carryOverChartColors(bar(DEEP_A, DEEP_B), next)).toEqual({ code: next, fixed: 0 });
  });
});

describe('fixWidgetChartColors 只补缺失（2026-12-03：模型按规范选的配色不再被覆盖）', () => {
  const bar = (fill: string) => `<svg viewBox="0 0 520 300" data-chart="bar" data-series="销售额">
  <rect x="60" y="120" width="60" height="160" style="fill:${fill}" data-x="一月" data-y="160"/>
  <rect x="180" y="60" width="60" height="220" data-x="二月" data-y="220"/>
</svg>`;

  test('模型写了颜色的柱保留；没写颜色的柱才补', () => {
    const { code, fixed } = fixWidgetChartColors(bar('var(--viz-teal-500)'), undefined, { onlyMissing: true });
    expect(fixed).toBe(1);
    expect(paintOf(code, /<rect[^>]*data-x="一月"[^>]*>/, 'fill')).toBe('var(--viz-teal-500)');
    // 「二月」没写颜色、又是最大值：按规范补强调色。
    expect(paintOf(code, /<rect[^>]*data-x="二月"[^>]*>/, 'fill')).toBe(STRONG);
  });

  test('默认（不传 onlyMissing）仍是旧行为：统一改色', () => {
    const { code } = fixWidgetChartColors(bar('var(--viz-teal-500)'));
    expect(paintOf(code, /<rect[^>]*data-x="一月"[^>]*>/, 'fill')).toBe(SOFT);
  });

  test('饼图相邻段同色是硬错误：即使写了颜色也重排', () => {
    const pie = `<svg viewBox="0 0 520 300" data-chart="pie">
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-purple-500)" stroke-width="44" stroke-dasharray="207.4 628.3" data-x="A" data-y="100"/>
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-purple-500)" stroke-width="44" stroke-dasharray="165.5 628.3" stroke-dashoffset="-209.4" data-x="B" data-y="80"/>
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-amber-500)" stroke-width="44" stroke-dasharray="249.3 628.3" stroke-dashoffset="-376.9" data-x="C" data-y="120"/>
</svg>`;
    const { code, fixed } = fixWidgetChartColors(pie, undefined, { onlyMissing: true });
    expect(fixed).toBeGreaterThan(0);
    const strokeOf = (x: string) => paintOf(code, new RegExp(`<circle[^>]*data-x="${x}"[^>]*>`), 'stroke');
    expect(strokeOf('A')).not.toBe(strokeOf('B'));
    // 首尾相接的两段也不能同色
    expect(strokeOf('A')).not.toBe(strokeOf('C'));
  });

  test('饼图相邻段都不同色：模型配色原样保留', () => {
    const pie = `<svg viewBox="0 0 520 300" data-chart="pie">
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-teal-500)" stroke-width="44" stroke-dasharray="207.4 628.3" data-x="A" data-y="100"/>
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-amber-500)" stroke-width="44" stroke-dasharray="165.5 628.3" stroke-dashoffset="-209.4" data-x="B" data-y="80"/>
  <circle cx="260" cy="130" r="100" fill="none" stroke="var(--viz-purple-500)" stroke-width="44" stroke-dasharray="249.3 628.3" stroke-dashoffset="-376.9" data-x="C" data-y="120"/>
</svg>`;
    expect(fixWidgetChartColors(pie, undefined, { onlyMissing: true })).toEqual({ code: pie, fixed: 0 });
  });
});
