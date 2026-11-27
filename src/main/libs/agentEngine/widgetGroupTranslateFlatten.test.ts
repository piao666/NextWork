import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { fixWidgetChartColors } from './widgetChartColorFix';
import { flattenWidgetGroupTranslates } from './widgetGroupTranslateFlatten';
import { fixWidgetPieBounds } from './widgetPieBounds';
import { fixWidgetPieShape } from './widgetPieShapeFix';

/**
 * 2026-11-27 诊断包「饼图异常」（会话 632a90d2，cv_4a75ef3e）原样：实心饼 `r=90 stroke-width=180`
 * 外沿 180、cy=180，图例 5 项各包一层 translate、局部坐标全是 (18,10)。
 */
const segment = (x: string, pct: number, dash: string, offset: string, color: string) =>
  `<circle cx="260" cy="180" r="90" fill="none" stroke-width="180" stroke-linecap="butt" stroke-dasharray="${dash}" stroke-dashoffset="${offset}" pathLength="565.49" data-x="${x}" data-y="${pct}%" data-pct="${pct}%" style="stroke:var(${color})"/>`;

const legendItem = (tx: number, label: string) =>
  `<g transform="translate(${tx},330)"><rect x="0" y="0" width="12" height="12" rx="2" style="fill:var(--accent-fill)"/>`
  + `<text x="18" y="10" font-size="12" fill="var(--text)">${label}</text></g>`;

const SCENE = '<svg data-chart="pie" width="100%" style="max-width:520px;display:block;margin:0 auto" viewBox="0 0 520 400" role="img">'
  + '<g transform="rotate(-90 260 180)">'
  + segment('A', 20, '111.1 565.49', '0', '--accent-fill')
  + segment('B', 30, '167.65 565.49', '-113.1', '--ok')
  + segment('C', 10, '54.55 565.49', '-282.74', '--warn')
  + segment('D', 25, '139.37 565.49', '-339.29', '--danger')
  + segment('E', 15, '82.82 565.49', '-480.66', '--muted')
  + '</g>'
  + `<g font-family="var(--font-body)">${legendItem(60, 'A 20%')}${legendItem(152, 'B 30%')}${legendItem(244, 'C 10%')}${legendItem(336, 'D 25%')}${legendItem(428, 'E 15%')}</g>`
  + '</svg>';

describe('flattenWidgetGroupTranslates', () => {
  test('图例项的平移加到色块 / 文字坐标上，transform 删掉；饼图的 rotate 分组不动', () => {
    const { code, fixed } = flattenWidgetGroupTranslates(SCENE);
    expect(fixed).toBe(5);
    expect(code).not.toContain('translate(');
    expect(code).toContain('rotate(-90 260 180)');
    expect(code).toContain('<rect x="60" y="330" width="12"');
    expect(code).toContain('<text x="78" y="340" font-size="12" fill="var(--text)">A 20%</text>');
    expect(code).toContain('<text x="446" y="340" font-size="12" fill="var(--text)">E 15%</text>');
  });

  test('嵌套平移逐层累加；缺省的坐标补上；translate 单参数只平移 x', () => {
    const svg = '<svg viewBox="0 0 400 300"><g transform="translate(100, 50)"><g transform="translate(10)">'
      + '<rect width="12" height="12"/><line x1="0" y1="0" x2="20" y2="0"/><polyline points="0,0 10,10"/></g></g></svg>';
    const { code, fixed } = flattenWidgetGroupTranslates(svg);
    expect(fixed).toBe(2);
    expect(code).toContain('<rect width="12" height="12" x="110" y="50"/>');
    expect(code).toContain('<line x1="110" y1="50" x2="130" y2="50"/>');
    expect(code).toContain('<polyline points="110,50 120,60"/>');
    expect(code).not.toContain('transform');
  });

  test('含 path / 带 transform 的子元素 / clip-path 的分组、scale 平移组合：原样保留', () => {
    const cases = [
      '<g transform="translate(10,10)"><path d="M0 0 L10 10"/></g>',
      '<g transform="translate(10,10)"><text x="0" y="0" transform="rotate(30)">字</text></g>',
      '<g transform="translate(10,10)" clip-path="url(#c)"><rect x="0" y="0" width="5" height="5"/></g>',
      '<g transform="translate(10,10) scale(2)"><rect x="0" y="0" width="5" height="5"/></g>',
      '<g transform="translate(10,10)"><text x="10%" y="0">字</text></g>',
    ];
    for (const body of cases) {
      const svg = `<svg viewBox="0 0 100 100">${body}</svg>`;
      expect(flattenWidgetGroupTranslates(svg)).toEqual({ code: svg, fixed: 0 });
    }
  });

  test('tspan 缺 x / y 是接着排，不补坐标', () => {
    const svg = '<svg viewBox="0 0 100 100"><g transform="translate(5,6)"><text x="1" y="2">甲<tspan dy="14">乙</tspan></text></g></svg>';
    const { code } = flattenWidgetGroupTranslates(svg);
    expect(code).toContain('<text x="6" y="8">甲<tspan dy="14">乙</tspan></text>');
  });
});

describe('诊断包「饼图异常」整条后处理', () => {
  const pipeline = (svg: string) => {
    let code = flattenWidgetGroupTranslates(svg).code;
    code = fixWidgetChartColors(code).code;
    code = fixWidgetPieBounds(code).code;
    return fixWidgetPieShape(code, '饼图（实心圆形，切分成扇形）').code;
  };

  test('校验兜底：未展开的平移分组里的文字不按字面坐标比，不再报 10 条叠字', () => {
    const issues = validateSvgGeometry(SCENE);
    expect(issues.filter(issue => issue.kind === 'text-text-overlap')).toEqual([]);
  });

  test('展开后：图例色块跟各段同色、实心饼缩回不压图例、校验无 severe', () => {
    const code = pipeline(SCENE);
    const legendFill = (label: string) => {
      const textX = Number(new RegExp(`<text x="([\\d.]+)"[^>]*>${label}</text>`).exec(code)?.[1]);
      const rect = new RegExp(`<rect x="${textX - 18}"[^>]*>`).exec(code)?.[0] ?? '';
      return /fill:\s*([^;"]+)/.exec(rect)?.[1];
    };
    expect(legendFill('A 20%')).toBe('var(--accent-fill)');
    expect(legendFill('B 30%')).toBe('var(--ok)');
    expect(legendFill('E 15%')).toBe('var(--muted)');

    const first = /<circle\b[^>]*data-x="A"[^>]*>/.exec(code)?.[0] ?? '';
    const r = Number(/\sr="([\d.]+)"/.exec(first)?.[1]);
    const sw = Number(/stroke-width="([\d.]+)"/.exec(first)?.[1]);
    const outer = r + sw / 2;
    expect(r - sw / 2).toBeLessThanOrEqual(1); // 仍是实心
    expect(outer).toBeLessThanOrEqual(180 - 8); // 不贴画布上沿
    expect(180 + outer).toBeLessThan(330); // 不压 y=330 的图例

    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });
});
