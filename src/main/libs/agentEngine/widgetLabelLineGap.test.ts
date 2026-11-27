import { describe, expect, test } from 'vitest';

import { validateSvgGeometry } from './canvasGeometryValidator';
import { gapWidgetLabelLines } from './widgetLabelLineGap';

/**
 * 2026-11-27「采购申请审批泳道图」现场简化：
 *   - 驳回线从「修改采购单」左边绕到「申请人」泳道，竖线 x=44 穿过泳道名「申请人」「部门主管」；
 *   - 「审批」右出的竖线 x=320 上写着「＞5000」，字身被线划掉。
 */
const lane = (y: number) => `<rect x="20" y="${y}" width="640" height="96" fill="#f5f5ff" stroke="#ccc"/>`;
const node = (x: number, y: number, label: string, w = 104) =>
  `<rect x="${x}" y="${y}" width="${w}" height="44" rx="8" fill="#e0e7ff"/>`
  + `<text x="${x + w / 2}" y="${y + 22}" text-anchor="middle" dominant-baseline="central">${label}</text>`;
const MARKER = '<defs><marker id="a"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>';

const scene = () => `<svg viewBox="0 0 680 328">${MARKER}`
  + lane(20) + lane(116) + lane(212)
  + '<text x="32" y="68" dominant-baseline="central" style="font-size:12px">申请人</text>'
  + '<text x="32" y="164" dominant-baseline="central" style="font-size:12px">部门主管</text>'
  + '<text x="32" y="260" dominant-baseline="central" style="font-size:12px">总监</text>'
  + node(100, 46, '提交采购单') + node(100, 142, '修改采购单') + node(240, 142, '审批', 104) + node(380, 238, '双审批')
  + '<text x="320" y="200" text-anchor="middle" dominant-baseline="central" style="font-size:12px">＞5000</text>'
  + '<g fill="none" stroke="#888" marker-end="url(#a)">'
  + '<polyline points="100,164 44,164 44,68 100,68"/>'
  + '<line x1="344" y1="164" x2="432" y2="164"/>'
  + '<polyline points="320,186 320,214 432,214 432,238"/>'
  + '</g></svg>';

const crossings = (svg: string) => validateSvgGeometry(svg)
  .filter(issue => issue.kind === 'text-line-overlap' && issue.severe)
  .map(issue => /文字「([^」]+)」/.exec(issue.description)?.[1]);

describe('gapWidgetLabelLines', () => {
  test('现场：校验器认出泳道名、线上标签被线穿过（泳道背景不再当成宿主框、polyline 也查）', () => {
    expect(new Set(crossings(scene()))).toEqual(new Set(['申请人', '部门主管', '＞5000']));
  });

  test('挖空后：两条穿字的线挂上遮罩，压线问题清零，文字与坐标原样不动', () => {
    const { code, fixed } = gapWidgetLabelLines(scene());
    expect(fixed).toBe(2);
    expect(code).toContain('<mask id="nw-label-gap-0" maskUnits="userSpaceOnUse"');
    expect(code).toContain('<polyline points="100,164 44,164 44,68 100,68" mask="url(#nw-label-gap-0)"/>');
    expect(code).toContain('<polyline points="320,186 320,214 432,214 432,238" mask="url(#nw-label-gap-0)"/>');
    // 没穿字的线不挂遮罩。
    expect(code).toContain('<line x1="344" y1="164" x2="432" y2="164"/>');
    // 挖空块：3 个被穿的文字各一个黑块，外加整画布白底。
    expect(code.match(/fill="black"/g)).toHaveLength(3);
    expect(crossings(code)).toEqual([]);
    // 遮罩里的矩形不被当成图上的框（不新增任何问题）。
    const before = validateSvgGeometry(scene()).filter(issue => issue.kind !== 'text-line-overlap').length;
    expect(validateSvgGeometry(code).filter(issue => issue.kind !== 'text-line-overlap')).toHaveLength(before);
  });

  test('可重复执行：再跑一次结果不变', () => {
    const once = gapWidgetLabelLines(scene()).code;
    const twice = gapWidgetLabelLines(once);
    expect(twice.code).toBe(once);
    expect(twice.fixed).toBe(1 + 1);
  });

  test('线挪开后重跑：旧遮罩被清掉', () => {
    const once = gapWidgetLabelLines(scene()).code;
    const moved = once
      .replace('points="100,164 44,164 44,68 100,68"', 'points="152,142 152,90"')
      .replace('points="320,186 320,214 432,214 432,238"', 'points="292,186 292,260 380,260"');
    const { code, fixed } = gapWidgetLabelLines(moved);
    expect(fixed).toBe(0);
    expect(code).not.toContain('<mask');
    expect(code).not.toContain('nw-label-gap');
  });

  test('不动：节点框里的文字（线连的就是这个框）、数据图、没穿字只是贴近的线', () => {
    const plain = `<svg viewBox="0 0 680 200">${MARKER}${node(20, 20, '提交')}${node(200, 20, '审批')}`
      + '<line x1="124" y1="42" x2="200" y2="42" marker-end="url(#a)"/>'
      + '<text x="162" y="28" text-anchor="middle" style="font-size:12px">是</text></svg>';
    expect(gapWidgetLabelLines(plain)).toEqual({ code: plain, fixed: 0 });

    const chart = '<svg viewBox="0 0 680 200" data-chart="line"><line x1="40" y1="20" x2="40" y2="180"/>'
      + '<text x="40" y="100" text-anchor="middle">100</text></svg>';
    expect(gapWidgetLabelLines(chart)).toEqual({ code: chart, fixed: 0 });
  });
});
