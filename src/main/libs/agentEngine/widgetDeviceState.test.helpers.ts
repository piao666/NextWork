// Regression: diagnostic 346d6975, device state machine. Only drawing data is retained.
export const DEVICE_STATE_BRIEF = `
图型：状态机（横排主链 + 下方异常态一行）
- 离线 → 空闲：上电联机
- 空闲 → 运行：派发任务
- 运行 → 暂停：暂停指令
- 暂停 → 运行：恢复指令
- 运行 → 空闲：任务完成
- 暂停 → 空闲：取消任务
- 运行 → 故障：运行异常
- 空闲 → 故障：自检失败
- 故障 → 维护中：派单维修
- 维护中 → 空闲：维修完成
- 维护中 → 离线：停机下线
`;

export const DEVICE_STATE_SVG = `<svg viewBox="0 0 680 400" width="100%" role="img" aria-label="设备状态机：离线、空闲、运行、暂停四个主状态与故障、维护中两个异常态之间的转移关系" style="max-width:680px;display:block;margin:0 auto"><defs data-nw-label-gap=""><mask id="nw-label-gap-0" maskUnits="userSpaceOnUse" x="0" y="0" width="680" height="400"><rect x="0" y="0" width="680" height="400" fill="white"/><rect x="328" y="211.4" width="56" height="17.2" fill="black"/><rect x="152" y="311.4" width="56" height="17.2" fill="black"/></mask></defs>
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M2 1L8 5L2 9" style="fill: none; stroke: context-stroke; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round"/>
    </marker>
  </defs>
  <style>
    .st { font-family: var(--viz-font-sans); font-size: 14px; font-weight: 500; }
    .lb { font-family: var(--viz-font-sans); font-size: 12px; font-weight: 400; }
  </style>

  <g>
    <rect x="20" y="60" width="96" height="44" rx="8" style="fill: var(--viz-blue-100); stroke: var(--viz-blue-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="68" y="82" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-blue-700)">离线</text>
  </g>
  <g>
    <rect x="196" y="60" width="96" height="44" rx="8" style="fill: var(--viz-blue-100); stroke: var(--viz-blue-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="244" y="82" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-blue-700)">空闲</text>
  </g>
  <g>
    <rect x="372" y="60" width="96" height="44" rx="8" style="fill: var(--viz-blue-100); stroke: var(--viz-blue-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="420" y="82" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-blue-700)">运行</text>
  </g>
  <g>
    <rect x="548" y="60" width="96" height="44" rx="8" style="fill: var(--viz-blue-100); stroke: var(--viz-blue-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="596" y="82" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-blue-700)">暂停</text>
  </g>

  <g>
    <rect x="192" y="248" width="96" height="44" rx="8" style="fill: var(--viz-red-50); stroke: var(--viz-red-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="240" y="270" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-red-700)">故障</text>
  </g>
  <g>
    <rect x="344" y="248" width="96" height="44" rx="8" style="fill: var(--viz-blue-300); stroke: var(--viz-blue-500); stroke-width: 0.5" vector-effect="non-scaling-stroke"/>
    <text x="392" y="270" text-anchor="middle" dominant-baseline="central" class="st" style="fill: var(--viz-blue-900)">维护中</text>
  </g>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="116" y1="82" x2="196" y2="82" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="156" y="62" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">上电联机</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="292" y1="82" x2="372" y2="82" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="332" y="62" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">派发任务</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="468" y1="82" x2="548" y2="82" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="508" y="62" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">暂停指令</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <polyline points="596,104 596,128 420,128 420,104" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="508" y="118" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">恢复指令</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <polyline points="420,104 420,128 244,128 244,104" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="332" y="118" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">任务完成</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <polyline points="596,104 596,168 68,168 68,104" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="332" y="158" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">取消任务</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="420" y1="104" x2="420" y2="248" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="436" y="188" text-anchor="start" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">运行异常</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="244" y1="104" x2="240" y2="248" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="256" y="188" text-anchor="start" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">自检失败</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <line x1="288" y1="270" x2="344" y2="270" vector-effect="non-scaling-stroke"/>
  </g>
  <text x="316" y="252" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">派单维修</text>

  <g style="fill:none;stroke:var(--viz-blue-500);stroke-width:1.5" marker-end="url(#arrow)">
    <polyline points="392,248 392,220 244,220 244,104" vector-effect="non-scaling-stroke" mask="url(#nw-label-gap-0)"/>
  </g>
  <text x="380" y="220" text-anchor="end" dominant-baseline="central" class="lb" style="fill: var(--viz-blue-500)">维修完成</text>

  <g style="fill:none;stroke:var(--viz-danger);stroke-width:1.5;stroke-dasharray:4 3" marker-end="url(#arrow)">
    <polyline points="344,270 320,270 320,320 40,320 40,104 20,104" vector-effect="non-scaling-stroke" mask="url(#nw-label-gap-0)"/>
  </g>
  <text x="180" y="320" text-anchor="middle" dominant-baseline="central" class="lb" style="fill: var(--viz-danger)">停机下线</text>
</svg>`;
