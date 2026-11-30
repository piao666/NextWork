import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { findPieBoundsIssues, fixWidgetPieBounds } from './widgetPieBounds';
import { findPieGeometryIssues } from './widgetPieGeometry';

/**
 * 2026-11-26 诊断包 5b33a9cf（「饼图 实心圆形」，cv_a931ee9b）：`r=120 stroke-width=240`，
 * 实际外沿 240，饼顶到 y=−60 被 viewBox 裁掉、下沿压住 y=356 的图例；原校验 issues=0 放行。
 */
const segment = (color: string, x: string, pct: number, dash: string, offset: string) =>
  `<circle cx="340" cy="180" r="120" fill="none" stroke="var(${color})" stroke-width="240" stroke-linecap="butt" stroke-dasharray="${dash}" stroke-dashoffset="${offset}" transform="rotate(-90 340 180)" data-x="${x}" data-y="${pct}%" data-pct="${pct}%"/>`;

const legend = (x: number, label: string) =>
  `<rect x="${x}" y="356" width="12" height="12" rx="3" fill="var(--ok)"/><text x="${x + 18}" y="366" dominant-baseline="central">${label}</text>`;

const SCENE = '<svg width="100%" viewBox="0 0 680 420" style="max-width:680px;display:block;margin:0 auto" xmlns="http://www.w3.org/2000/svg" role="img">'
  + '<g data-chart="pie">'
  + segment('--accent-fill', 'A', 20, '148.74 753.98', '0')
  + segment('--ok', 'B', 30, '224.2 753.98', '-150.8')
  + segment('--warn', 'C', 10, '73.44 753.98', '-376.99')
  + segment('--danger', 'D', 25, '186.5 753.98', '-452.39')
  + segment('--muted', 'E', 15, '111.1 753.98', '-640.89')
  + '</g>'
  + '<g style="text-anchor:middle"><text x="340" y="168" font-size="13" data-pie-center="label">合计</text>'
  + '<text x="340" y="192" font-size="24">100%</text></g>'
  + `<g style="font-size:12px">${legend(130, 'A 20%')}${legend(216, 'B 30%')}${legend(302, 'C 10%')}${legend(388, 'D 25%')}${legend(474, 'E 15%')}</g>`
  + '</svg>';

/** 环形图对照（同包 cv_e3c1ae04）：r=110 stroke-width=46，外沿 133，完整显示。 */
const ring = (cy: number, r: number, sw: number) => {
  const C = 2 * Math.PI * r;
  let cumulative = 0;
  const circles = [20, 30, 10, 25, 15].map((pct, index) => {
    const length = C * pct / 100;
    const tag = `<circle cx="340" cy="${cy}" r="${r}" fill="none" stroke="var(--ok)" stroke-width="${sw}" stroke-linecap="butt" stroke-dasharray="${(length - 2).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-cumulative).toFixed(2)}" data-x="${'ABCDE'[index]}" data-y="${pct}%" data-pct="${pct}%"/>`;
    cumulative += length;
    return tag;
  }).join('');
  return `<svg viewBox="0 0 680 400" data-chart="pie"><g transform="rotate(-90 340 ${cy})">${circles}</g>${legend(130, 'A 20%')}</svg>`;
};

describe('widgetPieBounds', () => {
  test('现场形态：实心饼外沿 240 越出画布顶 → 校验报 pie-outside-viewbox（severe），分段校验本身是过的', () => {
    expect(findPieGeometryIssues(SCENE)).toEqual([]);
    const issues = findPieBoundsIssues(SCENE);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'pie-outside-viewbox', severe: true });
    expect(issues[0].description).toContain('外沿半径 = r + stroke-width/2 = 240');
    expect(issues[0].description).toContain('上边超出 60px');
    expect(issues[0].description).toContain('「B 30%」');
    expect(issues[0].description).toContain('r="R/2" stroke-width="R"');
    expect(validateSvgGeometry(SCENE).some(issue => issue.kind === 'pie-outside-viewbox' && issue.severe)).toBe(true);
  });

  test('现场形态：程序改写成 r=60 stroke-width=120，段长 / 偏移按周长同比缩放，修完零 issue', () => {
    const { code, fixed } = fixWidgetPieBounds(SCENE);
    expect(fixed).toBe(1);
    expect(code).not.toContain('stroke-width="240"');
    expect(code.match(/r="60" fill="none"/g)).toHaveLength(5);
    expect(code.match(/stroke-width="120"/g)).toHaveLength(5);
    // A：(148.74 + 2) / 2 − 2 = 73.37；周长 753.98 / 2 = 376.99
    expect(code).toContain('stroke-dasharray="73.37 376.99" stroke-dashoffset="0"');
    expect(code).toContain('stroke-dashoffset="-320.44"');
    // 圆心、旋转、数据标注、图例不动
    expect(code).toContain('transform="rotate(-90 340 180)" data-x="E" data-y="15%" data-pct="15%"');
    expect(code).toContain('<rect x="130" y="356" width="12" height="12"');
    expect(findPieBoundsIssues(code)).toEqual([]);
    expect(findPieGeometryIssues(code)).toEqual([]);
    expect(validateSvgGeometry(code).filter(issue => issue.kind.startsWith('pie-'))).toEqual([]);
  });

  test('正常环形图（同包 cv_e3c1ae04）与画在界内的实心饼都不动', () => {
    const donut = ring(180, 110, 46);
    expect(fixWidgetPieBounds(donut)).toEqual({ code: donut, fixed: 0 });
    expect(findPieBoundsIssues(donut)).toEqual([]);
    // 正确写法的实心饼：r=60 stroke-width=120，外沿 120
    const solid = ring(180, 60, 120);
    expect(fixWidgetPieBounds(solid).fixed).toBe(0);
    expect(findPieBoundsIssues(solid)).toEqual([]);
  });

  test('环形图描边过粗越界：程序不改（不是实心写法），交给出图模型重画', () => {
    const thick = ring(150, 120, 100); // 外沿 170 > cy 150
    expect(fixWidgetPieBounds(thick).fixed).toBe(0);
    const issues = findPieBoundsIssues(thick);
    expect(issues).toHaveLength(1);
    expect(issues[0].description).toContain('上边超出 20px');
    expect(issues[0].description).not.toContain('r="R/2"');
  });

  test('坐标不在根坐标系（translate）整图跳过，避免误报', () => {
    const shifted = SCENE.replace('<g data-chart="pie">', '<g data-chart="pie" transform="translate(0 100)">');
    expect(findPieBoundsIssues(shifted)).toEqual([]);
    expect(fixWidgetPieBounds(shifted).fixed).toBe(0);
  });

  test('整份 HTML（宿主快照脚本里拼了不带 viewBox 的 `<svg xmlns=…>` 字符串）照样识别', () => {
    const html = '<!doctype html><html><body><script>const s=\'<svg xmlns="http://www.w3.org/2000/svg" width="\'+w+\'">\';</script>'
      + `${SCENE}</body></html>`;
    expect(findPieBoundsIssues(html)).toHaveLength(1);
    expect(fixWidgetPieBounds(html).fixed).toBe(1);
  });

  test('非饼图：普通虚线圆不算圆弧分段', () => {
    const svg = '<svg viewBox="0 0 200 200"><circle cx="10" cy="10" r="40" stroke-width="60" stroke-dasharray="4 4"/>'
      + '<circle cx="10" cy="10" r="40" stroke-width="60" stroke-dasharray="4 4"/></svg>';
    expect(findPieBoundsIssues(svg)).toEqual([]);
    expect(fixWidgetPieBounds(svg).fixed).toBe(0);
  });
});
