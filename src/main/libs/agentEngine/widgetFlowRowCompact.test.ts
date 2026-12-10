import { describe, expect, test } from 'vitest';

import { CanvasVerticalFlowGeometry } from '../../../shared/canvas/constants';
import { validateSvgGeometry } from './canvasGeometryValidator';
import { compactWidgetFlowRows, ROW_GAP_TARGET_PX } from './widgetFlowRowCompact';

const ARROW_DEFS = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker></defs>';

// 2026-11-26 会话「依次讲解登录 / 支付 / 退款」的「订单支付流程」原图几何：第一行下方没有出口框，
// 第二行仍被压到 cy = 276，换行竖线 (413,74)→(413,244) 长 170px。
const paymentFlow = `<svg width="100%" viewBox="0 0 504 428" xmlns="http://www.w3.org/2000/svg">${ARROW_DEFS}
<rect x="20" y="30" width="80" height="44" rx="8"/>
<rect x="180" y="30" width="102" height="44" rx="8"/>
<rect x="362" y="30" width="102" height="44" rx="8"/>
<rect x="20.5" y="254" width="102" height="44" rx="8"/>
<path d="M413,244 L482.5,276 L413,308 L343.5,276 Z"/>
<rect x="182.5" y="254" width="102" height="44" rx="8"/>
<rect x="355.5" y="364" width="115" height="44" rx="8"/>
<rect x="251.5" y="364" width="80" height="44" rx="8"/>
<g text-anchor="middle" dominant-baseline="central">
<text x="60" y="52">提交订单</text>
<text x="231" y="52">选择支付方式</text>
<text x="413" y="52">调用支付接口</text>
<text x="413" y="276">支付是否成功？</text>
<text x="233.5" y="276">更新订单状态</text>
<text x="71.5" y="276">发送支付通知</text>
<text x="413" y="386">提示支付失败</text>
<text x="291.5" y="386">返回支付</text>
</g>
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<line x1="100" y1="52" x2="180" y2="52"/>
<line x1="282" y1="52" x2="362" y2="52"/>
<line x1="413" y1="74" x2="413" y2="244"/>
<line x1="343.5" y1="276" x2="284.5" y2="276"/>
<line x1="182.5" y1="276" x2="122.5" y2="276"/>
<line x1="413" y1="308" x2="413" y2="364"/>
<line x1="355.5" y1="386" x2="331.5" y2="386"/>
</g>
<text x="314.5" y="256" text-anchor="middle" dominant-baseline="central">是</text>
<text x="429" y="336" text-anchor="start" dominant-baseline="central">否</text>
</svg>`;

const shift = 170 - ROW_GAP_TARGET_PX;

describe('compactWidgetFlowRows', () => {
  test('第一行下方没有出口框：第二行整体上移，换行竖线收到 56px，viewBox 同步变矮', () => {
    const { code, fixed } = compactWidgetFlowRows(paymentFlow);
    expect(fixed).toBe(1);
    expect(code).toContain(`viewBox="0 0 504 ${428 - shift}"`);
    expect(code).toContain(`<line x1="413" y1="74" x2="413" y2="${244 - shift}"/>`);
    expect(code).toContain(`d="M413,${244 - shift} L482.5,${276 - shift} L413,${308 - shift} L343.5,${276 - shift} Z"`);
    expect(code).toContain(`<rect x="182.5" y="${254 - shift}"`);
    expect(code).toContain(`<text x="429" y="${336 - shift}"`);
    // 第一行不动。
    expect(code).toContain('<rect x="362" y="30" width="102" height="44" rx="8"/>');
    // 平移不引入新的几何问题。
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual(
      validateSvgGeometry(paymentFlow).filter(issue => issue.severe),
    );
  });

  test('已经紧凑的图不动（再跑一遍是幂等的）', () => {
    const once = compactWidgetFlowRows(paymentFlow).code;
    expect(compactWidgetFlowRows(once)).toEqual({ code: once, fixed: 0 });
  });

  test('第一行下方有出口框（退款、登录图形态）：出口框到第二行只剩 60px，不动', () => {
    const withExitRow = paymentFlow
      .replace('<rect x="20.5" y="254"', '<rect x="180" y="140" width="102" height="44" rx="8"/><rect x="20.5" y="254"')
      .replace('<line x1="413" y1="74"', '<line x1="231" y1="74" x2="231" y2="140"/><line x1="413" y1="74"');
    expect(compactWidgetFlowRows(withExitRow).fixed).toBe(0);
  });

  test('空白带被一根横线分成两段时，只收紧最大的那一段（横线跟着下方一起平移）', () => {
    const withBypass = paymentFlow.replace(
      '<line x1="355.5" y1="386"',
      '<path d="M50,74 L50,160 L300,160"/><line x1="355.5" y1="386"',
    );
    // 74→160 与 160→244 两段，较大的 86px 收到 56px，下方整体上移 30。
    const { code, fixed } = compactWidgetFlowRows(withBypass);
    expect(fixed).toBe(1);
    expect(code).toContain('viewBox="0 0 504 398"');
    expect(code).toContain('d="M50,74 L50,130 L300,130"');
    expect(code).toContain('<line x1="413" y1="74" x2="413" y2="214"/>');
  });

  test('空白带里有不挂在竖线旁的文字就不动', () => {
    const withNote = paymentFlow.replace('</svg>', '<text x="150" y="160">备注</text></svg>');
    expect(compactWidgetFlowRows(withNote).fixed).toBe(0);
  });

  test('数据图、带 transform 的图不动', () => {
    expect(compactWidgetFlowRows(paymentFlow.replace('<svg ', '<svg data-chart="bar" ')).fixed).toBe(0);
    expect(compactWidgetFlowRows(paymentFlow.replace('<rect x="20" y="30"', '<rect transform="translate(0,0)" x="20" y="30"')).fixed).toBe(0);
  });

  test('横排流程图不按竖向主链收紧：竖直箭头少于水平箭头时只收最大那一条空白带', () => {
    // 订单支付图 2 根竖线、5 根横线；菱形 → 出口框那根 56px 竖线只随第二行平移，不被收到 30。
    const { code } = compactWidgetFlowRows(paymentFlow);
    expect(code).toContain(`<line x1="413" y1="${308 - shift}" x2="413" y2="${364 - shift}"/>`);
  });
});

/**
 * 竖向流程图（2026-12-08 用户截图「公司组织架构图」）：集团 → 事业群 → 事业部 → 部门 → 项目组
 * 一列排开，模型照通用「垂直间距 60」画，每根箭头 60px。用户口径：竖着的流程图箭头画短一点，
 * 取原来的一半（30）；线上有字时按字的长度适当加长。坐标取自诊断包 4e27a36c 的 cv_9d21f650…。
 */
describe('compactWidgetFlowRows 竖向流程图', () => {
  const BARE = CanvasVerticalFlowGeometry.BareArrowLengthPx;
  const node = (y: number, label: string) =>
    `<rect x="280" y="${y}" width="120" height="44" rx="8" style="fill:var(--viz-blue-100);stroke:var(--viz-blue-500);stroke-width:0.5"/>`
    + `<text x="340" y="${y + 22}" text-anchor="middle" dominant-baseline="central" style="font-size:14px">${label}</text>`;
  const arrow = (y1: number, y2: number) =>
    `<g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)"><line x1="340" y1="${y1}" x2="340" y2="${y2}"/></g>`;
  const orgChart = (extra = '') => `<svg viewBox="0 0 680 520" width="100%">${ARROW_DEFS}
${node(40, '集团')}${arrow(84, 144)}
${node(144, '事业群')}${arrow(188, 248)}
${node(248, '事业部')}${arrow(292, 352)}
${node(352, '部门')}${arrow(396, 456)}
${node(456, '项目组')}${extra}
</svg>`;

  test('无标签：每根 60px 的箭头都收到 30px，节点依次上移，viewBox 同步变矮', () => {
    const { code, fixed } = compactWidgetFlowRows(orgChart());
    expect(fixed).toBe(1);
    const cut = 60 - BARE;
    // 节点 i（从 0 起）上移 i × 30。
    expect(code).toContain('<rect x="280" y="40"');
    expect(code).toContain(`<rect x="280" y="${144 - cut}"`);
    expect(code).toContain(`<rect x="280" y="${248 - cut * 2}"`);
    expect(code).toContain(`<rect x="280" y="${456 - cut * 4}"`);
    expect(code).toContain(`<text x="340" y="${478 - cut * 4}"`);
    // 每根箭头长 30，首尾仍落在上下节点边上。
    expect(code).toContain(`<line x1="340" y1="84" x2="340" y2="${84 + BARE}"/>`);
    expect(code).toContain(`<line x1="340" y1="${396 - cut * 3}" x2="340" y2="${396 - cut * 3 + BARE}"/>`);
    expect(code).toContain(`viewBox="0 0 680 ${520 - cut * 4}"`);
    // 收紧不引入新的几何问题。
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });

  test('已经是短箭头的竖向图不动（幂等）', () => {
    const once = compactWidgetFlowRows(orgChart()).code;
    expect(compactWidgetFlowRows(once)).toEqual({ code: once, fixed: 0 });
  });

  test('线旁有字：这一段按字长加长（max(30, 字宽 + 16)），字移到收紧后的线段中点', () => {
    // 「审批通过后下发」7 个汉字 × 12px = 84px，线长 = 84 + 16 = 100；原线 188→248 只有 60，不拉长。
    // 再把这一段拉成 160px（事业群底 188 → 事业部顶 348）看收紧。
    const label = '<text x="356" y="268" text-anchor="start" dominant-baseline="central" style="font-size:12px">审批通过后下发</text>';
    const long = orgChart(label)
      .replace('<line x1="340" y1="188" x2="340" y2="248"/>', '<line x1="340" y1="188" x2="340" y2="348"/>')
      .replace(/(<rect x="280" y=")(248|352|456)(")/g, (_m, a, y, b) => `${a}${Number(y) + 100}${b}`)
      .replace(/(<text x="340" y=")(270|374|478)(")/g, (_m, a, y, b) => `${a}${Number(y) + 100}${b}`)
      .replace('<line x1="340" y1="292" x2="340" y2="352"/>', '<line x1="340" y1="392" x2="340" y2="452"/>')
      .replace('<line x1="340" y1="396" x2="340" y2="456"/>', '<line x1="340" y1="496" x2="340" y2="556"/>')
      .replace('viewBox="0 0 680 520"', 'viewBox="0 0 680 620"');
    const labelled = 12 * 7 + CanvasVerticalFlowGeometry.LabelClearancePx;
    const { code } = compactWidgetFlowRows(long);
    // 带字的这一段收到 100px（不是 30）。
    expect(code).toContain(`<line x1="340" y1="${188 - 30}" x2="340" y2="${188 - 30 + labelled}"/>`);
    // 字跟到收紧后的线段中点。
    expect(code).toContain(`<text x="356" y="${188 - 30 + labelled / 2}"`);
    // 其余不带字的段仍收到 30。
    const nodeAfterLabel = 188 - 30 + labelled;
    expect(code).toContain(`<rect x="280" y="${nodeAfterLabel}"`);
    expect(code).toContain(`<line x1="340" y1="${nodeAfterLabel + 44}" x2="340" y2="${nodeAfterLabel + 44 + BARE}"/>`);
    expect(validateSvgGeometry(code).filter(issue => issue.severe)).toEqual([]);
  });

  test('线旁短标签（是 / 否）不足以撑长：仍收到 30', () => {
    const label = '<text x="356" y="114" text-anchor="start" dominant-baseline="central" style="font-size:12px">是</text>';
    const { code } = compactWidgetFlowRows(orgChart(label));
    expect(code).toContain(`<line x1="340" y1="84" x2="340" y2="${84 + BARE}"/>`);
    expect(code).toContain(`<text x="356" y="${84 + BARE / 2}"`);
  });

  test('空白带里有不挂在竖线旁的文字：这一段不动，其余段照收', () => {
    const note = '<text x="40" y="114" style="font-size:12px">备注</text>';
    const { code, fixed } = compactWidgetFlowRows(orgChart(note));
    expect(fixed).toBe(1);
    expect(code).toContain('<line x1="340" y1="84" x2="340" y2="144"/>');
    expect(code).toContain(`<line x1="340" y1="188" x2="340" y2="${188 + BARE}"/>`);
  });
});
