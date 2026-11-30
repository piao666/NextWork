import { describe, expect, test } from 'vitest';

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
});
