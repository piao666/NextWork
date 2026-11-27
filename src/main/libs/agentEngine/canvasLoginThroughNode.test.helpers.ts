/**
 * 2026-11-27 会话 b5b5f7d0「依次讲解用户登录、订单支付、售后退款」登录图（cv_d2300e7b…，几何重驱后
 * 交付的那一版，结构与首版 cv_90a0838f… 相同）的主干：
 *   - 判定「密码正确？」的「否」「是」两条出边都从菱形下顶点 (540,84) 出发；
 *   - 「否」连到正下方的「密码错误 · 计数+1」，「是」要去更下面的「是否锁定？」，直线穿过错误框；
 *   - 「是」标签放在 (556,146)，正好压在错误框的上边线上。
 * 原图开头的「格式正确？」与「提示错误」「登录成功」等节点与本问题无关，略去。
 */
export const LOGIN_THROUGH_NODE_SVG = `<svg width="100%" viewBox="0 0 680 430" role="img">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
<rect x="20" y="30" width="106" height="44" rx="8"/>
<text x="73" y="52" text-anchor="middle" dominant-baseline="central" style="font-size:13px">输入账号密码</text>
<path d="M376,20 L428,52 L376,84 L324,52 Z"/>
<text x="376" y="52" text-anchor="middle" dominant-baseline="central" style="font-size:13px">账号存在？</text>
<path d="M540,20 L592,52 L540,84 L488,52 Z"/>
<text x="540" y="52" text-anchor="middle" dominant-baseline="central" style="font-size:13px">密码正确？</text>
<rect x="468" y="140" width="144" height="44" rx="8"/>
<text x="540" y="162" text-anchor="middle" dominant-baseline="central" style="font-size:13px">密码错误 · 计数+1</text>
<line x1="126" y1="52" x2="324" y2="52" marker-end="url(#arrow)"/>
<line x1="428" y1="52" x2="488" y2="52" marker-end="url(#arrow)"/>
<text x="458" y="32" text-anchor="middle" dominant-baseline="central" style="font-size:12px">是</text>
<line x1="540" y1="84" x2="540" y2="140" marker-end="url(#arrow)"/>
<text x="556" y="112" text-anchor="start" dominant-baseline="central" style="font-size:12px">否</text>
<line x1="540" y1="84" x2="540" y2="232" marker-end="url(#arrow)"/>
<text x="556" y="146" text-anchor="start" dominant-baseline="central" style="font-size:12px">是</text>
<path d="M540,232 L592,264 L540,296 L488,264 Z"/>
<text x="540" y="264" text-anchor="middle" dominant-baseline="central" style="font-size:13px">是否锁定？</text>
<rect x="312" y="140" width="128" height="44" rx="8"/>
<text x="376" y="162" text-anchor="middle" dominant-baseline="central" style="font-size:13px">提示账号不存在</text>
<line x1="376" y1="84" x2="376" y2="140" marker-end="url(#arrow)"/>
<text x="392" y="112" text-anchor="start" dominant-baseline="central" style="font-size:12px">否</text>
<rect x="358" y="242" width="106" height="44" rx="8"/>
<text x="411" y="264" text-anchor="middle" dominant-baseline="central" style="font-size:13px">生成凭证</text>
<rect x="468" y="352" width="144" height="44" rx="8"/>
<text x="540" y="374" text-anchor="middle" dominant-baseline="central" style="font-size:13px">提示锁定</text>
<line x1="540" y1="296" x2="540" y2="352" marker-end="url(#arrow)"/>
<text x="556" y="324" text-anchor="start" dominant-baseline="central" style="font-size:12px">是</text>
<line x1="488" y1="264" x2="464" y2="264" marker-end="url(#arrow)"/>
<text x="476" y="244" text-anchor="middle" dominant-baseline="central" style="font-size:12px">否</text>
</svg>`;
