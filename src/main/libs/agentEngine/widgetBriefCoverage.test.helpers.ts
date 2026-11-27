/**
 * 说明书 ↔ 成图核对的测试素材：全部取自真实会话的出图结果（只去掉 vector-effect / aria-label）。
 */

/** 2026-11-26 会话 5c1b705d 登录图重画版（cv_37e9ba06）的说明书。 */
export const LOGIN_REDRAW_BRIEF = [
  '修改上一张图: 是',
  '用户明确不满: 否',
  '问题：用户登录系统经过哪些步骤、有哪些分支？',
  '图型：流程图',
  '骨架内容：',
  '- 输入账号密码 → 格式校验',
  '- 格式校验 → 通过 → 查询账号状态',
  '- 格式校验 → 不通过 → 提示格式错误',
  '- 查询账号状态 → 正常 → 验证密码',
  '- 查询账号状态 → 异常 → 提示账号异常',
  '- 验证密码 → 正确 → 生成登录凭证',
  '- 验证密码 → 错误 → 记录失败次数',
  '- 记录失败次数 → 达到上限 → 锁定账号',
  '- 记录失败次数 → 未达上限 → 返回重新输入',
  '- 生成登录凭证 → 登录成功',
  '强调：验证密码是核心安全环节',
  '排版问题修正：',
  '1. 文字压住了不属于它的节点框（涉及：「错误」）',
  '2. 文字互相重叠（涉及：「登录成功」、「提示格式错误」）',
].join('\n');

/**
 * 同一张图的成图：漏画「提示账号异常」「锁定账号」（中下方留了一个空红框），「正常」连到了
 * 「登录成功」文字、「正确」连到了「记录失败次数」，「生成登录凭证」没有入边。
 */
export const LOGIN_REDRAW_SVG = `<svg width="100%" viewBox="0 0 680 284" xmlns="http://www.w3.org/2000/svg" role="img">
<defs>
<marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker>
</defs>
<g style="font-family:var(--font-body)">
<g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
<rect x="20" y="30" width="106" height="44" rx="8"/>
<rect x="366" y="30" width="120" height="44" rx="8"/>
<rect x="526" y="30" width="120" height="44" rx="8"/>
</g>
<g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
<rect x="186" y="30" width="120" height="44" rx="8"/>
<rect x="526" y="130" width="120" height="44" rx="8"/>
</g>
<g style="fill:color-mix(in srgb, var(--accent-fill) 40%, var(--card));stroke:var(--accent-fill);stroke-width:1">
<rect x="20" y="130" width="120" height="44" rx="8"/>
</g>
<g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1">
<rect x="186" y="220" width="120" height="44" rx="8"/>
<rect x="366" y="220" width="120" height="44" rx="8"/>
<rect x="526" y="220" width="120" height="44" rx="8"/>
</g>
<g style="font-size:13px;font-weight:500;fill:var(--text-strong);text-anchor:middle;dominant-baseline:central">
<text x="73" y="52">输入账号密码</text>
<text x="246" y="52">格式校验</text>
<text x="426" y="52">查询账号状态</text>
<text x="586" y="52">验证密码</text>
<text x="80" y="152">生成登录凭证</text>
<text x="426" y="152">登录成功</text>
<text x="586" y="152">记录失败次数</text>
<text x="246" y="242">提示格式错误</text>
<text x="586" y="242">返回重新输入</text>
</g>
<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<line x1="126" y1="52" x2="186" y2="52"/>
<line x1="306" y1="52" x2="366" y2="52"/>
<line x1="486" y1="52" x2="526" y2="52"/>
<line x1="246" y1="74" x2="246" y2="220"/>
<line x1="426" y1="74" x2="426" y2="130"/>
<line x1="586" y1="74" x2="586" y2="130"/>
<line x1="140" y1="152" x2="426" y2="152"/>
<line x1="586" y1="174" x2="586" y2="220"/>
</g>
<g style="fill:var(--muted);font-size:12px;font-weight:400;dominant-baseline:central">
<text x="156" y="40" text-anchor="middle">通过</text>
<text x="442" y="102" text-anchor="start">正常</text>
<text x="602" y="102" text-anchor="start">正确</text>
<text x="283" y="132" text-anchor="middle">不通过</text>
<text x="602" y="197" text-anchor="start">错误</text>
</g>
</g>
</svg>`;

/** 2026-11-26 会话 5c1b705d 支付图重画版（cv_756918de）的说明书。 */
export const PAYMENT_REDRAW_BRIEF = [
  '修改上一张图: 是',
  '用户明确不满: 否',
  '问题：用户下单支付经过哪些环节、有哪些结果分支？',
  '图型：流程图',
  '骨架内容：',
  '- 提交订单 → 校验库存',
  '- 校验库存 → 充足 → 生成支付单',
  '- 校验库存 → 不足 → 提示缺货',
  '- 生成支付单 → 选择支付方式',
  '- 选择支付方式 → 发起支付',
  '- 发起支付 → 成功 → 更新订单状态 → 通知发货',
  '- 发起支付 → 失败 → 提示支付失败',
  '- 发起支付 → 超时 → 取消订单释放库存',
  '强调：支付结果处理决定订单最终状态',
].join('\n');

/**
 * 同一张图的成图：「发起支付」往下的线指向空白、「成功」线从半空起笔，「失败」「超时」两条出边
 * 没画，「取消订单 → 通知发货」是一根不该有的线。
 */
export const PAYMENT_REDRAW_SVG = `<svg viewBox="0 0 680 348" width="100%" role="img" style="max-width:680px;display:block;margin:0 auto;font-family:var(--font-body)">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker>
  </defs>
  <g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
    <rect x="20" y="30" width="80" height="44" rx="8"/>
    <rect x="130" y="30" width="80" height="44" rx="8"/>
    <rect x="330" y="30" width="96" height="44" rx="8"/>
    <rect x="456" y="30" width="110" height="44" rx="8"/>
    <rect x="596" y="30" width="64" height="44" rx="8"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
    <polygon points="268,20 320,52 268,84 216,52"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--accent-fill) 40%, var(--card));stroke:var(--accent-fill);stroke-width:1">
    <rect x="360" y="200" width="104" height="44" rx="8"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--ok) 24%, var(--card));stroke:var(--ok);stroke-width:1">
    <rect x="500" y="200" width="104" height="44" rx="8"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1">
    <rect x="216" y="140" width="104" height="44" rx="8"/>
    <rect x="496" y="140" width="104" height="44" rx="8"/>
    <rect x="596" y="200" width="64" height="84" rx="8"/>
  </g>
  <g style="fill:var(--text-strong);font-size:13px;font-weight:400;text-anchor:middle;dominant-baseline:central">
    <text x="60" y="52">提交订单</text>
    <text x="170" y="52">校验库存</text>
    <text x="268" y="52">库存充足？</text>
    <text x="378" y="52">生成支付单</text>
    <text x="511" y="52">选择支付方式</text>
    <text x="628" y="52">发起支付</text>
    <text x="412" y="222">更新订单状态</text>
    <text x="552" y="222">通知发货</text>
    <text x="268" y="162">提示缺货</text>
    <text x="548" y="162">提示支付失败</text>
    <text x="628" y="222">取消订单</text>
    <text x="628" y="242">释放库存</text>
  </g>
  <g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
    <line x1="100" y1="52" x2="130" y2="52"/>
    <line x1="210" y1="52" x2="216" y2="52"/>
    <line x1="320" y1="52" x2="330" y2="52"/>
    <line x1="426" y1="52" x2="456" y2="52"/>
    <line x1="566" y1="52" x2="596" y2="52"/>
    <line x1="268" y1="84" x2="268" y2="140"/>
    <line x1="628" y1="74" x2="628" y2="140"/>
    <path d="M628 200 L628 200 L604 200"/>
    <path d="M628,160 L628,176 L412,176 L412,200"/>
    <path d="M548,140 L548,130 L60,130 L60,74"/>
  </g>
  <g style="font-size:12px;font-weight:400;dominant-baseline:central">
    <text x="326" y="42" text-anchor="start" style="fill:var(--ok)">是</text>
    <text x="284" y="112" text-anchor="start" style="fill:var(--danger)">否</text>
    <text x="644" y="112" text-anchor="start" style="fill:var(--muted)">超时</text>
    <text x="644" y="192" text-anchor="start" style="fill:var(--ok)">成功</text>
    <text x="610" y="112" text-anchor="end" style="fill:var(--danger)">失败</text>
  </g>
</svg>`;

/** 历史回放里一张画对了的登录图（cv_7cf487ce）：说明书写法啰嗦（骨架 + 节点原文 + 连线标签三段）。 */
export const LOGIN_CLEAN_BRIEF = [
  '修改上一张图: 否',
  '用户明确不满: 否',
  '问题：用户登录流程的步骤和判定分支',
  '图型：流程图',
  '骨架内容：',
  '- 开始 → 输入账号密码 → 校验格式 → 校验账号密码 → 验证通过 → 登录成功',
  '- 校验格式 → 格式错误 → 提示错误 → 返回输入',
  '- 校验账号密码 → 验证失败 → 提示错误 → 返回输入',
  '连线标签：',
  '- 校验格式 → 格式错误：格式不符',
  '- 校验格式 → 校验账号密码：通过',
  '- 校验账号密码 → 验证失败：失败',
  '- 校验账号密码 → 验证通过：通过',
  '- 格式错误 → 提示错误',
  '- 验证失败 → 提示错误',
  '- 提示错误 → 返回输入',
  '强调：校验账号密码（核心验证环节）',
].join('\n');

export const LOGIN_CLEAN_SVG = `<svg width="100%" viewBox="0 0 680 388" xmlns="http://www.w3.org/2000/svg" role="img">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker>
  </defs>
  <g style="fill:color-mix(in srgb, var(--info) 24%, var(--card));stroke:var(--info);stroke-width:1">
    <rect x="20" y="30" width="112" height="44" rx="8"/>
    <rect x="248" y="324" width="80" height="44" rx="8"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--warn) 24%, var(--card));stroke:var(--warn);stroke-width:1">
    <polygon points="214,20 266,52 214,84 162,52"/>
    <polygon points="362.5,20 419,52 362.5,84 306,52"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--ok) 24%, var(--card));stroke:var(--ok);stroke-width:1">
    <rect x="459" y="30" width="80" height="44" rx="8"/>
    <rect x="579" y="30" width="80" height="44" rx="8"/>
  </g>
  <g style="fill:color-mix(in srgb, var(--danger) 24%, var(--card));stroke:var(--danger);stroke-width:1">
    <rect x="174" y="140" width="80" height="44" rx="8"/>
    <rect x="322.5" y="140" width="80" height="44" rx="8"/>
    <rect x="248" y="232" width="80" height="44" rx="8"/>
  </g>
  <g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
    <line x1="132" y1="52" x2="162" y2="52"/>
    <line x1="266" y1="52" x2="306" y2="52"/>
    <line x1="419" y1="52" x2="459" y2="52"/>
    <line x1="539" y1="52" x2="579" y2="52"/>
    <line x1="214" y1="84" x2="214" y2="140"/>
    <line x1="362.5" y1="84" x2="362.5" y2="140"/>
    <line x1="288" y1="208" x2="288" y2="232"/>
    <line x1="288" y1="276" x2="288" y2="324"/>
  </g>
  <g style="fill:none;stroke:var(--muted);stroke-width:1">
    <line x1="214" y1="184" x2="214" y2="208"/>
    <line x1="362.5" y1="184" x2="362.5" y2="208"/>
    <line x1="214" y1="208" x2="362.5" y2="208"/>
  </g>
  <g style="font-family:var(--font-body);font-size:13px;font-weight:400;fill:var(--text-strong)">
    <text x="76" y="52" text-anchor="middle" dominant-baseline="central">输入账号密码</text>
    <text x="214" y="52" text-anchor="middle" dominant-baseline="central">校验格式</text>
    <text x="362.5" y="52" text-anchor="middle" dominant-baseline="central">校验账号密码</text>
    <text x="499" y="52" text-anchor="middle" dominant-baseline="central">验证通过</text>
    <text x="619" y="52" text-anchor="middle" dominant-baseline="central">登录成功</text>
    <text x="214" y="162" text-anchor="middle" dominant-baseline="central">格式错误</text>
    <text x="362.5" y="162" text-anchor="middle" dominant-baseline="central">验证失败</text>
    <text x="288" y="254" text-anchor="middle" dominant-baseline="central">提示错误</text>
    <text x="288" y="346" text-anchor="middle" dominant-baseline="central">返回输入</text>
  </g>
  <g style="font-family:var(--font-body);font-size:12px;font-weight:400">
    <text x="286" y="32" text-anchor="middle" dominant-baseline="central" style="fill:var(--ok)">通过</text>
    <text x="439" y="32" text-anchor="middle" dominant-baseline="central" style="fill:var(--ok)">通过</text>
    <text x="230" y="112" text-anchor="start" dominant-baseline="central" style="fill:var(--danger)">格式不符</text>
    <text x="378.5" y="112" text-anchor="start" dominant-baseline="central" style="fill:var(--danger)">失败</text>
  </g>
</svg>`;
