/**
 * 2026-12-02 诊断包 832d2314「手机选购筛选主链路」现场。
 *
 * 首版：节点 / 文字齐全，判定「主用途是？」缺出边、「是」挂在入边上（severe 2），被几何重驱打回。
 * 重画版（cv_bcb8a63e，原样摘录）：出图模型带上一版开思考重画，只交回 `<defs>` 和两组连线，
 * 节点框与文字整块没了；原几何校验对它报 0 个问题，替换了首版。
 */

export const PHONE_FLOW_REDRAW_BRIEF = [
  '修改上一张图: 是',
  '用户明确不满: 否',
  '问题：电商手机筛选器里，用户从进入筛选到拿到可比清单要经过哪些步骤与分支',
  '图型：流程图',
  '主链节点：',
  '「设定预算区间」→「选品牌与系统」→ 判定「主用途是？」',
  '判定「主用途是？」向内只有一条入边，来自「选品牌与系统」；向外四条出边都从菱形引出，每条边都带标签：',
  '- 拍照影像 →「勾选影像配置」',
  '- 游戏性能 →「勾选芯片散热」',
  '- 长续航 →「勾选电池快充」',
  '- 轻薄便携 →「勾选尺寸重量」',
  '四个分支节点分别向内连到「勾选内存存储」',
  '「勾选内存存储」→ 判定「结果数大于零？」',
  '判定「结果数大于零？」同样只有一条入边，向外两条出边都从菱形引出并带标签：是 →「横向对比机型」；否 →「放宽非核心条件」',
  '「放宽非核心条件」回退到「勾选内存存储」，这是全图唯一一条回退线',
  '强调：预算区间是整条链路唯一必选项，其余步骤都可跳过',
].join('\n');

/** 首版的说明书（「修改上一张图: 否」）。 */
export const PHONE_FLOW_FIRST_BRIEF = PHONE_FLOW_REDRAW_BRIEF.replace('修改上一张图: 是', '修改上一张图: 否');

/** 首版的简化替身：节点框 + 框内文字 + 主链连线（只用来当「有文字的上一版」）。 */
export const PHONE_FLOW_FIRST_SVG = [
  '<svg width="100%" viewBox="0 0 670 434" role="img" aria-label="手机选购筛选流程图">',
  '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>',
  '<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">',
  '<path d="M122,52 L182,52"/><path d="M284,52 L346.5,52"/>',
  '</g>',
  '<g style="fill:var(--card);stroke:var(--info);stroke-width:1">',
  '<rect x="20" y="30" width="102" height="44" rx="8"/><rect x="182" y="30" width="102" height="44" rx="8"/>',
  '</g>',
  '<path d="M403,20 L459.5,52 L403,84 L346.5,52 Z"/>',
  '<g text-anchor="middle" dominant-baseline="central" style="font-size:13px">',
  '<text x="71" y="52">设定预算区间</text><text x="233" y="52">选品牌与系统</text><text x="403" y="52">主用途是？</text>',
  '</g>',
  '</svg>',
].join('');

/** 重画版原样（cv_bcb8a63e62b243a9829f8eacbf746827 的 SVG 部分）。 */
export const PHONE_FLOW_WIRES_ONLY_SVG = `<svg width="100%" viewBox="0 0 678 508" style="max-width:678px;display:block;margin:0 auto;font-family:var(--font-body)" role="img" aria-label="手机选购筛选流程图：从设定预算区间经主用途分支到横向对比机型的筛选主链路">
<defs>
<marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--muted)"/></marker>
</defs>

<g style="fill:none;stroke:var(--muted);stroke-width:1" marker-end="url(#arrow)">
<path d="M122,52 L202,52" vector-effect="non-scaling-stroke"/>
<path d="M304,52 L384,52" vector-effect="non-scaling-stroke"/>
<path d="M440.5,84 L440.5,126" vector-effect="non-scaling-stroke"/>
<path d="M440.5,190 L440.5,244" vector-effect="non-scaling-stroke"/>
<path d="M440.5,308 L440.5,368" vector-effect="non-scaling-stroke"/>
<path d="M495,270 L556,270" vector-effect="non-scaling-stroke"/>
<path d="M503,393 L503,430" vector-effect="non-scaling-stroke"/>
<path d="M386,452 L386,452" vector-effect="non-scaling-stroke"/>
</g>

<g style="fill:none;stroke:var(--muted);stroke-width:1">
<path d="M340.5,190 L340.5,210 L70,210 L70,96" vector-effect="non-scaling-stroke"/>
<path d="M395,190 L395,210 L70,210" vector-effect="non-scaling-stroke"/>
</g>
</svg>`;
