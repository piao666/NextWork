/**
 * Canvas Widget 的宿主基线。
 *
 * 引擎侧的 `buildWidgetDocument()`（`openclaw/src/canvas/wrap.ts`）只注入一套
 * 通用基础样式，令牌名是 `--surface` / `--card` / `--text` 这一套；而设计规范
 * 文档（WorkBuddy 的《可视化指南》与我们的适配版）通篇用 `--color-background-primary`
 * 这类命名。两边对不上时 `var(--color-*)` 全部未定义，模型写出来的配色整体失效。
 *
 * 另外还有两个缺口：
 *  - 引擎的 `themeBridge` 只应用父页面推来的 `openclaw:widget-theme` 令牌，而
 *    NextWork 客户端从不推；iframe 是 opaque origin，`prefers-color-scheme`
 *    只能读到操作系统配色，读不到应用内 12 套主题。
 *  - 引擎基础样式里没有 `.sr-only`，设计规范要求 HTML 组件放一句话摘要。
 *
 * 这里统一补齐，全部不改动 vendored 引擎：别名走 CSS 变量，主题令牌复用引擎
 * 已有的桥接消息。
 */

/**
 * 设计规范使用的 `--color-*` 变量 → 引擎令牌（`--surface` / `--text` 等）。
 *
 * 映射到引擎令牌而不是应用变量：引擎令牌由 `openclaw:widget-theme` 消息注入，
 * 主题切换时值会自动更新，别名无需重算。
 */
const COLOR_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['--color-background-primary', '--card'],
  ['--color-background-secondary', '--surface'],
  ['--color-background-tertiary', '--surface'],
  ['--color-background-info', '--info-subtle'],
  ['--color-background-success', '--ok-subtle'],
  ['--color-background-warning', '--warn-subtle'],
  ['--color-background-danger', '--danger-subtle'],
  ['--color-text-primary', '--text-strong'],
  ['--color-text-secondary', '--muted'],
  ['--color-text-tertiary', '--muted'],
  ['--color-text-info', '--info'],
  ['--color-text-success', '--ok'],
  ['--color-text-warning', '--warn'],
  ['--color-text-danger', '--danger'],
  ['--color-border-tertiary', '--border'],
  ['--color-border-secondary', '--border-strong'],
  ['--color-border-primary', '--border-strong'],
  ['--color-border-info', '--info'],
  ['--color-border-success', '--ok'],
  ['--color-border-warning', '--warn'],
  ['--color-border-danger', '--danger'],
  ['--border-radius-md', '--radius'],
  ['--border-radius-lg', '--radius'],
  ['--border-radius-xl', '--radius'],
  ['--font-sans', '--font-body'],
  ['--font-serif', '--font-body'],
  ['--font-mono', '--font-mono'],
];

/**
 * `--viz-*` 语义令牌 → 引擎令牌（2026-12-03）。
 *
 * 设计规范正文改由 `resources/widget-guidelines/*.md` 承载（对标 dsh-inline-visualizer
 * 的 `_core.md` 契约）。那套文档通篇用中立命名空间 `--viz-*`，与宿主的 `--card` /
 * `--text-strong` 对不上时，模型写出的 `var(--viz-bg-primary)` 会整体失效、元素变透明。
 * 这里做一层别名，两套命名同时可用：
 *
 *  - 语义令牌映射到宿主令牌 → 主题切换时自动跟随，模型不必写深浅两份；
 *  - 色阶（`--viz-{hue}-{level}`）是绝对色卡，见 VIZ_PALETTE，由本文件按主题翻转。
 */
const VIZ_SEMANTIC_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['--viz-bg-primary', '--card'],
  ['--viz-bg-secondary', '--surface'],
  ['--viz-bg-tertiary', '--elevated'],
  ['--viz-text-primary', '--text-strong'],
  ['--viz-text-secondary', '--muted'],
  ['--viz-text-tertiary', '--muted'],
  ['--viz-border-subtle', '--border'],
  ['--viz-border-default', '--border-strong'],
  ['--viz-border-strong', '--border-strong'],
  ['--viz-info', '--info'],
  ['--viz-success', '--ok'],
  ['--viz-warning', '--warn'],
  ['--viz-danger', '--danger'],
  ['--viz-radius-sm', '--radius'],
  ['--viz-radius-md', '--radius'],
  ['--viz-radius-lg', '--radius'],
  ['--viz-font-sans', '--font-body'],
  ['--viz-font-serif', '--font-body'],
  ['--viz-font-mono', '--font-mono'],
  // diagram.md 的分层配色 / 时间线要求「描边用 `var(--viz-accent-fill)` 对应色」，
  // 但这两个令牌此前没有别名：模型照规范写就会整块失效（描边 / 圆点消失）。
  ['--viz-accent', '--accent'],
  ['--viz-accent-fill', '--accent-fill'],
];

/**
 * 8 色系 × 6 级色阶（取自 dsh-inline-visualizer `guidelines/_core.md` §2，实际色值一致）。
 *
 * 级别语义固定（规范正文按它引用，改顺序会破坏所有图）：
 *   50 最浅填充（容器底） / 100 浅填充（卡片、节点） / 300 中间调（深色模式描边）
 *   500 强调与描边 / 700 浅底上的标题文字 / 900 深底上的文字与深色模式填充
 *
 * **深色模式整体镜像翻转**（50↔900、100↔700、300↔500）：模型只需写一份
 * `var(--viz-blue-100)`，浅色是浅底、深色是深底，不必自己写 `[data-viz-theme]` 分支。
 * 这与 dsh 的做法不同（它要求模型写两份），但更贴合 WorkBuddy「配色随主题走」的行为，
 * 也少一类「浅色下发黑」的失败。
 */
const VIZ_RAMP_LEVELS = [50, 100, 300, 500, 700, 900] as const;

const VIZ_PALETTE: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['neutral', ['#F7F7F6', '#EDEDEB', '#C6C6C2', '#8B8B86', '#4A4A47', '#232322']],
  ['blue', ['#EEF5FD', '#CFE3F9', '#8FB8E8', '#3B7DD8', '#1E4E96', '#12305C']],
  ['teal', ['#E9F6F2', '#C2E7DC', '#7FC9B4', '#1F9E7E', '#106552', '#0A3D33']],
  ['green', ['#EFF6E8', '#D2E6BE', '#9BC46F', '#5E9427', '#3A6016', '#233C0D']],
  ['amber', ['#FDF3E2', '#F7DEB0', '#EFB35B', '#C1811B', '#7E530F', '#4C3309']],
  ['coral', ['#FCEEE9', '#F6CDBE', '#EE9C7C', '#D45E33', '#8A3C20', '#542514']],
  ['red', ['#FBECEC', '#F4C4C4', '#E88E8E', '#D04545', '#872B2B', '#521A1A']],
  ['purple', ['#F1EEFC', '#D6CDF5', '#A99BE4', '#7259CE', '#4A3985', '#2D2351']],
];

/** 浅色档的色阶声明。 */
const buildVizRampDeclarations = (): string => VIZ_PALETTE
  .flatMap(([hue, values]) => VIZ_RAMP_LEVELS.map((level, i) => `--viz-${hue}-${level}:${values[i]}`))
  .join(';');

/** 深色档：同一组色阶按 [900,700,500,300,100,50] 镜像。 */
const buildVizRampDarkDeclarations = (): string => VIZ_PALETTE
  .flatMap(([hue, values]) => VIZ_RAMP_LEVELS.map((level, i) => {
    const mirrored = values[VIZ_RAMP_LEVELS.length - 1 - i];
    return `--viz-${hue}-${level}:${mirrored}`;
  }))
  .join(';');

const buildVizSemanticDeclarations = (): string => VIZ_SEMANTIC_ALIASES
  .map(([alias, source]) => `${alias}:var(${source})`)
  .join(';');

/**
 * 引擎基础样式里没有、但设计规范依赖的类，以及与规范对齐的默认值。
 *
 * 2026-12-04：引擎默认是 h1 18 / h2 16 / h3 14、字重 600、边框 1px，而规范（对标
 * WorkBuddy）是 h1 15 / h2 14 / h3 13、只用 400 / 500 两档字重、边框 0.5px。
 * 模型不写字号的裸标题、不写边框的表单控件会落到引擎默认值，一张卡片里出现两套口径。
 * 这里把默认值改成与规范一致（选择器与引擎同为元素选择器，本样式在后，胜出）；
 * 模型自己写了内联 style 的仍以内联为准。
 */
const BASELINE_EXTRA_STYLES = `
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}
html,body{background:transparent}
body>svg,body>div>svg{display:block;margin-left:auto;margin-right:auto;max-width:min(100%,760px);height:auto}
h1,h2,h3{font-weight:500}
h1{font-size:15px}h2{font-size:14px}h3{font-size:13px}
.metric{font-weight:500}
button,input,select,textarea,.card{border-width:0.5px}
html:has(>body.svg-widget),body.svg-widget{overflow:hidden}
[data-nw-chart-tip]{position:fixed;z-index:2147483647;pointer-events:none;display:none;max-width:280px;padding:6px 10px;border-radius:6px;background:rgba(24,24,27,.92);color:#fff;font:12px/1.5 var(--font-body,sans-serif);box-shadow:0 4px 12px rgba(0,0,0,.18)}
[data-nw-chart-tip] .nw-tip-title{font-weight:500;margin-bottom:2px}
[data-nw-chart-tip] .nw-tip-row{display:flex;align-items:center;gap:6px;white-space:nowrap}
[data-nw-chart-tip] .nw-tip-swatch{width:10px;height:10px;border-radius:2px;flex:none;border:1px solid rgba(255,255,255,.7)}
/* Upgrade legacy pale-blue data bars without changing card/node fills or custom hues. */
svg[data-chart="bar"] rect[data-x][data-y]{--viz-blue-100:var(--viz-blue-300)}
svg[data-chart] [data-y]{transition:opacity .15s ease,stroke-width .15s ease}
@media (prefers-reduced-motion:reduce){svg[data-chart] [data-y]{transition:none}}
`;

/**
 * 2026-11-12：模型按设计规范写 `<svg width="100%" viewBox="0 0 520 H">`，
 * 卡片约 1100px 宽，图会被放大约 2 倍（14px 字显示成约 28px，节点和高度也翻倍）。
 * 这里把每个顶层 SVG 的 `max-width` 设为它 viewBox 的宽度，最多按 1:1 显示、
 * 不放大，并居中。上面 CSS 里的 760px 上限是脚本执行前和无 viewBox 时的兜底。
 * 模型自己写了 `max-width` 的不覆盖。
 */
/*
 * 2026-11-13：模型算错坐标时元素会越出 viewBox，例如 4 列 Head 的最右边界 770，
 * 而 viewBox 宽 760，Head 4 被裁掉一截。`fit` 用 `getBBox()` 量出实际内容范围，
 * 只要有越界，就把 viewBox 扩到包住全部内容并留 10px 边距；同时把 max-width
 * 里等于旧宽度的值同步改成新宽度，保持 1:1。内容没越界时不动。字体加载后
 * 文字宽度会变，所以在 load 和 fonts.ready 时各再跑一次。
 *
 * 2026-11-13：模型有时把连线组写成 `<g style="stroke-width:1">`，漏了 fill / stroke。
 * SVG 默认填充黑色、默认不描边：直线完全不可见，L / U 形折线被闭合填成黑块。
 * `lines` 兜底：开口的 path / line / polyline 若自身和祖先都没声明 fill（也没有
 * class，可能由样式表控制），补 `fill:none`；算出来不描边的线补默认描边色。
 * 闭合 path（形状、箭头）和 marker / defs 内的元素不动。
 */
/*
 * 2026-11-24（会话 01e03dcb，饼图改环形图）：模型给环形分段 `<circle>` 加了
 * `vector-effect="non-scaling-stroke"`，dasharray / dashoffset 随之按屏幕像素计算，
 * SVG 被缩小后屏幕周长变短、偏移却不变，后几段被挤出圆周消失，放大窗口才完整。
 * `arcs` 兜底历史图：dasharray 一个周期 ≥ 周长 90% 的圆（圆弧分段 / 进度环）去掉
 * vector-effect（属性与内联 style 都清）。新图由主进程 widgetArcStrokeFix 出图时就去掉。
 */
/*
 * 2026-11-25（用户登录流程图现场）：根 SVG 的 `<title>` 被浏览器显示成原生悬浮提示，鼠标一停就在
 * 图上弹出「用户登录流程图」方框，用户以为是多画了一个节点。`rootTitle` 把根节点的直接子 `<title>`
 * 转存到 aria-label（已有则不覆盖）后移除，无障碍信息不丢。只动根上的标题：节点内的 `<title>`
 * （设计规范允许把副标题 / 备注放进去）仍是悬浮看详情的入口。
 */
const SVG_NO_UPSCALE_SCRIPT = `<script data-nextwork-widget-svg-cap>(()=>{
const roots=()=>[...document.querySelectorAll('svg[viewBox]')].filter(el=>!(el.parentElement&&el.parentElement.closest('svg')));
const vbOf=el=>{const v=(el.getAttribute('viewBox')||'').trim().split(/[\\s,]+/).map(Number);return v.length===4&&v.every(Number.isFinite)&&v[2]>0&&v[3]>0?v:null;};
const fit=el=>{const vb=vbOf(el);if(!vb)return;let b;try{b=el.getBBox();}catch(e){return;}if(!b||!(b.width>0)||!(b.height>0))return;
const r=vb[0]+vb[2],btm=vb[1]+vb[3],T=0.5,P=10;
if(b.x>=vb[0]-T&&b.y>=vb[1]-T&&b.x+b.width<=r+T&&b.y+b.height<=btm+T)return;
const x0=b.x<vb[0]-T?b.x-P:vb[0],y0=b.y<vb[1]-T?b.y-P:vb[1],x1=b.x+b.width>r+T?b.x+b.width+P:r,y1=b.y+b.height>btm+T?b.y+b.height+P:btm;
const nw=Math.ceil(x1-x0),nh=Math.ceil(y1-y0);
el.setAttribute('viewBox',[Math.floor(x0),Math.floor(y0),nw,nh].join(' '));
const ow=Math.round(vb[2])+'px';if(el.style.maxWidth&&el.style.maxWidth.includes(ow))el.style.maxWidth=el.style.maxWidth.replace(ow,nw+'px');};
const cap=el=>{if(el.style.maxWidth)return;const vb=vbOf(el);if(!vb)return;el.style.maxWidth='min(100%,'+Math.round(vb[2])+'px)';el.style.marginLeft='auto';el.style.marginRight='auto';if(getComputedStyle(el).display==='inline')el.style.display='block';};
const hasFill=(p,root)=>{for(let n=p;n;n=n.parentElement){if((n.getAttribute&&(n.getAttribute('fill')!==null||n.getAttribute('class')))||(n.style&&n.style.fill))return true;if(n===root)break;}return false;};
const lines=root=>{for(const p of root.querySelectorAll('path,line,polyline')){
if(p.closest&&p.closest('marker,defs,symbol,clipPath,mask,pattern'))continue;
const tag=(p.tagName||'').toLowerCase();
const open=tag==='path'?!/[zZ]/.test(p.getAttribute('d')||''):true;
if(open&&!hasFill(p,root))p.style.fill='none';
const cs=getComputedStyle(p);
if(cs.stroke==='none'&&(tag==='line'||cs.fill==='none'))p.style.stroke='var(--border-strong, #94a3b8)';}};
const dashLen=raw=>{if(!raw||/^\\s*none\\s*$/i.test(raw))return 0;const v=String(raw).trim().split(/[\\s,]+/).map(parseFloat);if(!v.length||v.some(n=>!Number.isFinite(n)||n<0))return 0;const s=v.reduce((a,b)=>a+b,0);return v.length%2?s*2:s;};
const arcs=root=>{for(const c of root.querySelectorAll('circle')){
const ve=c.getAttribute('vector-effect');if(!(ve&&/non-scaling-stroke/i.test(ve))&&!(c.style&&/non-scaling-stroke/i.test(c.style.vectorEffect||'')))continue;
const r=parseFloat(c.getAttribute('r'));if(!(r>0))continue;
if(dashLen((c.style&&c.style.strokeDasharray)||c.getAttribute('stroke-dasharray'))<2*Math.PI*r*0.9)continue;
c.removeAttribute('vector-effect');if(c.style)c.style.vectorEffect='';}};
const rootTitle=el=>{for(const t of [...el.children]){if((t.tagName||'').toLowerCase()!=='title')continue;const s=(t.textContent||'').trim();if(s&&!el.hasAttribute('aria-label'))el.setAttribute('aria-label',s);t.remove();}};
const run=()=>{for(const el of roots()){rootTitle(el);lines(el);arcs(el);fit(el);cap(el);}};
run();addEventListener('DOMContentLoaded',run);addEventListener('load',run);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(run);
})();</script>`;

/*
 * 2026-11-23：数据图悬浮交互。原先饼图只有 `<title>`（浏览器原生延迟小黄框），
 * 柱状 / 折线完全没有悬浮；模型自写的交互 JS 质量不稳，实测提示框把「亿元」换算
 * 成「万亿」时错了 10 倍（北京 5.21万亿 显示成 52.1万亿）。
 *
 * 改为宿主统一提供：模型只在 SVG 上标 `data-*`，这里负责高亮、准线与
 * 提示框。**数值原样显示 `data-y` 文本，不做任何单位换算**。约定：
 *   - 根：`<svg data-chart="bar|line|pie|radar" data-plot="x0 y0 x1 y1">`（plot = 绘图区，
 *     缺省时取数据元素的并集包围盒）
 *   - 数据元素：`data-x`（类目）`data-y`（带单位的显示值）`data-series`（系列名，可选）
 *     `data-axis="left|right"`（双轴时标右轴）`data-pct`（饼图占比，可选）
 *   - 饼图中心：`<text data-pie-center="label|value|pct">`，悬浮时换成当前段，移开恢复
 * 2026-11-26（诊断包 7cbfcb81「各星期数据柱状图」悬浮无高亮无准线）：出图模型漏写根上的
 * `data-chart`，原先整张图静默跳过。现在根上没写（或写了宿主不认的值）时按数据元素推断
 * （`nwInferKind`，口径同主进程 widgetChartKindFix，但 line 不再核对数据线 —— 宿主兜底宁可
 * 多给悬浮）：带 data-pct / 圆弧虚线段 → pie，
 * 有数据 `<rect>` → bar，≥2 个数据 `<circle>` → line；推断出来后补写到根上。
 * 没有任何 `[data-x][data-y]` 元素的图（流程图等）不受影响，`<title>` 仍是兜底。
 * 接管的图会移除其内全部 `<title>`（根标题先转存到 aria-label），
 * 否则浏览器原生提示会和宿主提示框叠成两层回显。
 *
 * 2026-12-09：悬浮或按下数据时，横纵轴只保留定位虚线，不再叠加动态数值、类目或彩色徽标。
 * 原有刻度、轴标题与浮动提示框保持不变，双轴的准线仍投影到对应一侧。
 * 雷达图按二维距离选取维度，只显示该维度各系列的提示框，不画直角坐标准线或动态标签。
 *
 * 2026-11-30（「热门目的地 Top10」横向条形图）：悬浮逻辑只有竖向一套——高亮带竖着横跨
 * 整根柱、准线从柱中点垂到 x 轴、类目徽标落在数值轴上，`data-y` 徽标又压住左侧城市名。现在按数据柱
 * 包围盒判横向（`nwIsHorizontalBars`：左边对齐、高度一致、各柱上下分开不重叠）：按指针 y 就近取类目，
 * 高亮带横向铺满绘图区，准线从柱端垂到 x 轴；类目本身就写在纵轴旁，不再另画
 * 类目徽标。同一类目重复绘制的强调柱（同数值同几何）只回显一次（`nwDedupeItems`）。
 * 横向条形图的数值本来就写在柱端、提示框里也有，x 轴上不再画数值徽标（压在刻度上反而挡字），只留准线。
 *
 * 2026-11-30（「国内出游规模」左右两个面板：人次 / 花费各一套 2025年、2026年）：按 data-x 分组时
 * 左右两根「2026年」被当成同一列，高亮带横跨两个面板、提示框把人次和花费并成一个类目、右面板的
 * 数值回显画到了左面板的 y 轴上。现在同一类目的元素之间夹着别的类目时拆成独立的列（`nwSplitPanels`），
 * 水平准线投影到该列左侧最近的那条竖向实线轴上（`nwPanelAxisX`，没有竖轴时退回绘图区左边界）。
 *
 * 纯函数（就近列、分组、提示框定位、图型推断）单独放在 HELPERS 里，便于单测。
 */
export const WidgetChartKind = {
  Bar: 'bar',
  Line: 'line',
  Pie: 'pie',
  Radar: 'radar',
} as const;
export type WidgetChartKind = typeof WidgetChartKind[keyof typeof WidgetChartKind];

const CHART_HOVER_HELPERS = `
const nwChartKind=${JSON.stringify(WidgetChartKind)};
function nwNearestIndex(centers,x){let best=-1,dist=Infinity;for(let i=0;i<centers.length;i++){const d=Math.abs(centers[i]-x);if(d<dist){dist=d;best=i;}}return best;}
function nwParseBox(raw){const v=String(raw||'').trim().split(/[\\s,]+/).map(Number);return v.length===4&&v.every(Number.isFinite)&&v[2]>v[0]&&v[3]>v[1]?{x0:v[0],y0:v[1],x1:v[2],y1:v[3]}:null;}
function nwGroupByX(items){const order=[];const map=new Map();for(const it of items){if(!map.has(it.x)){map.set(it.x,[]);order.push(it.x);}map.get(it.x).push(it);}return order.map(k=>({x:k,items:map.get(k)}));}
function nwTooltipPos(px,py,w,h,vw,vh,gap){let left=px+gap,top=py+gap;if(left+w>vw-4)left=px-gap-w;if(left<4)left=4;if(top+h>vh-4)top=py-gap-h;if(top<4)top=4;return{left:left,top:top};}
function nwInferKind(raw,els){const k=String(raw||'').trim().toLowerCase();if(Object.values(nwChartKind).includes(k))return k;if(!els.length)return null;
if(els.some(e=>e.pct||(e.tag==='circle'&&e.dashed)))return nwChartKind.Pie;if(els.some(e=>e.tag==='rect'))return nwChartKind.Bar;if(els.filter(e=>e.tag==='circle').length>=2)return nwChartKind.Line;return null;}
function nwIsHorizontalBars(boxes){const b=boxes.filter(Boolean);if(b.length<2)return false;const tol=1.5;
const left=Math.min(...b.map(r=>r.x0));if(!b.every(r=>Math.abs(r.x0-left)<=tol))return false;
const h=b[0].y1-b[0].y0;if(!(h>0)||!b.every(r=>Math.abs((r.y1-r.y0)-h)<=tol))return false;
const ys=[...new Set(b.map(r=>Math.round(r.cy)))].sort((p,q)=>p-q);if(ys.length<2)return false;
return ys.slice(1).every((y,i)=>y-ys[i]>h+tol);}
function nwDedupeItems(items){return items.filter((it,i)=>!items.slice(i+1).some(o=>o.v===it.v&&Math.abs(o.b.x0-it.b.x0)<=0.5&&Math.abs(o.b.x1-it.b.x1)<=0.5&&Math.abs(o.b.y0-it.b.y0)<=0.5&&Math.abs(o.b.y1-it.b.y1)<=0.5));}
function nwSplitPanels(groups,pos){const all=groups.flatMap((g,gi)=>g.items.map(it=>({gi:gi,c:pos(it)})));const out=[];
groups.forEach((g,gi)=>{const sorted=[...g.items].sort((a,b)=>pos(a)-pos(b));let cur=[];let part=0;
for(const it of sorted){if(cur.length){const lo=pos(cur[cur.length-1]),hi=pos(it);if(all.some(o=>o.gi!==gi&&o.c>lo+0.5&&o.c<hi-0.5)){out.push({x:g.x,key:g.x+'#'+part,items:cur});part+=1;cur=[];}}cur.push(it);}
if(cur.length)out.push({x:g.x,key:part?g.x+'#'+part:g.x,items:cur});});return out;}
function nwPanelAxisX(axisXs,x0,fallback){let best=null;for(const x of axisXs)if(x<=x0+0.5&&(best==null||x>best))best=x;return best==null?fallback:best;}
function nwLineIntersect(a,b){const d=(a.a[0]-a.b[0])*(b.a[1]-b.b[1])-(a.a[1]-a.b[1])*(b.a[0]-b.b[0]);if(Math.abs(d)<1e-6)return null;
const t=((a.a[0]-b.a[0])*(b.a[1]-b.b[1])-(a.a[1]-b.a[1])*(b.a[0]-b.b[0]))/d;return{x:a.a[0]+t*(a.b[0]-a.a[0]),y:a.a[1]+t*(a.b[1]-a.a[1])};}
/*
 * 雷达图的几何签名：同一维度的各系列数据点落在一条过中心的射线上，不同维度的这些线交于同一点。
 * 折线 / 面积图同一类目的点按 x 竖直排列（各条线平行），交集为空，因此不会被误认成雷达图。
 * groups = [{pts:[[x,y],…]}]，每个类目一组；认不出返回 null。
 */
function nwRadarCenter(groups){const lines=[];for(const g of groups){if(!g.pts||g.pts.length<2)continue;
const a=g.pts[0],b=g.pts[g.pts.length-1];if(Math.hypot(b[0]-a[0],b[1]-a[1])<1)continue;lines.push({a:a,b:b});}
if(lines.length<3)return null;const c=nwLineIntersect(lines[0],lines[1]);if(!c||!Number.isFinite(c.x)||!Number.isFinite(c.y))return null;
for(const l of lines){const dx=l.b[0]-l.a[0],dy=l.b[1]-l.a[1];const d=Math.abs(dx*(c.y-l.a[1])-dy*(c.x-l.a[0]))/Math.hypot(dx,dy);if(d>8)return null;}
return c;}
function nwPolyPoints(raw){const v=String(raw||'').trim().split(/[\\s,]+/).filter(Boolean).map(Number);
if(v.length<6||v.length%2||!v.every(Number.isFinite))return null;const out=[];for(let i=0;i<v.length;i+=2)out.push([v[i],v[i+1]]);return out;}
function nwRegularCenter(pts){const n=pts.length;if(n<3)return null;let cx=0,cy=0;
for(const p of pts){cx+=p[0];cy+=p[1];}cx/=n;cy/=n;const rs=pts.map(p=>Math.hypot(p[0]-cx,p[1]-cy));
const min=Math.min(...rs),max=Math.max(...rs);if(!(min>5)||max/min>1.03)return null;return[cx,cy];}
`;

const CHART_HOVER_SCRIPT = `<script data-nextwork-widget-chart-hover>(()=>{
${CHART_HOVER_HELPERS}
const NS='http://www.w3.org/2000/svg';
let tip=null;const active=new Set();
const tipEl=()=>{if(tip&&tip.isConnected)return tip;tip=document.createElement('div');tip.setAttribute('data-nw-chart-tip','');document.body.appendChild(tip);return tip;};
const hideTip=()=>{if(tip)tip.style.display='none';};
const placeTip=(cx,cy)=>{if(!tip||tip.style.display==='none')return;const p=nwTooltipPos(cx,cy,tip.offsetWidth,tip.offsetHeight,innerWidth,innerHeight,12);tip.style.left=p.left+'px';tip.style.top=p.top+'px';};
const showTip=(title,rows,cx,cy)=>{const t=tipEl();t.replaceChildren();const h=document.createElement('div');h.className='nw-tip-title';h.textContent=title;t.appendChild(h);
for(const r of rows){const row=document.createElement('div');row.className='nw-tip-row';const sw=document.createElement('span');sw.className='nw-tip-swatch';sw.style.background=r.color;row.appendChild(sw);
const label=document.createElement('span');label.textContent=(r.series?r.series+': ':'')+r.value+(r.pct?' ('+r.pct+')':'');row.appendChild(label);t.appendChild(row);}
t.style.display='block';placeTip(cx,cy);};
const isPaint=v=>v&&v!=='none'&&v!=='transparent'&&v!=='rgba(0, 0, 0, 0)'&&!v.startsWith('url');
const colorOf=el=>{const cs=getComputedStyle(el);if(isPaint(cs.fill))return cs.fill;if(isPaint(cs.stroke))return cs.stroke;return 'currentColor';};
const toSvg=(svg,x,y)=>{const m=svg.getScreenCTM();if(!m)return null;return new DOMPoint(x,y).matrixTransform(m.inverse());};
const boxOf=(svg,el)=>{const r=el.getBoundingClientRect();const a=toSvg(svg,r.left,r.top),b=toSvg(svg,r.right,r.bottom);if(!a||!b)return null;
return{x0:Math.min(a.x,b.x),y0:Math.min(a.y,b.y),x1:Math.max(a.x,b.x),y1:Math.max(a.y,b.y),cx:(a.x+b.x)/2,cy:(a.y+b.y)/2};};
const items=svg=>[...svg.querySelectorAll('[data-x][data-y]')].filter(el=>!el.closest('[data-nw-overlay]'));
const rowOf=el=>({color:colorOf(el),series:el.getAttribute('data-series')||'',value:el.getAttribute('data-y')||'',pct:el.getAttribute('data-pct')||''});
const mk=(tag,attrs)=>{const n=document.createElementNS(NS,tag);for(const k in attrs)n.setAttribute(k,String(attrs[k]));return n;};
const dash=(parent,x1,y1,x2,y2,color)=>{const l=mk('line',{x1:x1,y1:y1,x2:x2,y2:y2,'stroke-dasharray':'4 3','vector-effect':'non-scaling-stroke'});l.style.cssText='fill:none;stroke-width:1;stroke:'+color;parent.appendChild(l);};
const remember=(el,key,value)=>{const k='data-nw-orig-'+key;if(!el.hasAttribute(k))el.setAttribute(k,value==null?'':value);};
const restore=el=>{for(const name of el.getAttributeNames()){if(!name.startsWith('data-nw-orig-'))continue;const key=name.slice(13),v=el.getAttribute(name);
if(key==='opacity')el.style.opacity=v;else if(key==='stroke-width')el.style.strokeWidth=v;else if(key==='text')el.textContent=v;else if(v)el.setAttribute(key,v);else el.removeAttribute(key);el.removeAttribute(name);}};
const clear=svg=>{const st=svg.__nwChart;if(!st)return;st.key=null;for(const n of svg.querySelectorAll('[data-nw-overlay]'))n.remove();
for(const el of svg.querySelectorAll('*'))if(el.getAttributeNames().some(n=>n.startsWith('data-nw-orig-')))restore(el);active.delete(svg);if(!active.size)hideTip();};
const plotOf=(svg,boxes)=>{const p=nwParseBox(svg.getAttribute('data-plot'));if(p)return p;let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
for(const b of boxes){if(!b)continue;x0=Math.min(x0,b.x0);y0=Math.min(y0,b.y0);x1=Math.max(x1,b.x1);y1=Math.max(y1,b.y1);}return{x0:x0,y0:y0,x1:x1,y1:y1};};
const topChild=(svg,el)=>{let n=el;while(n&&n.parentNode!==svg)n=n.parentNode;return n;};
const verticalAxisXs=svg=>{const xs=[];for(const l of svg.querySelectorAll('line')){if(l.closest('[data-nw-overlay]'))continue;
const x1=Number(l.getAttribute('x1')),x2=Number(l.getAttribute('x2')),y1=Number(l.getAttribute('y1')),y2=Number(l.getAttribute('y2'));
if(![x1,x2,y1,y2].every(Number.isFinite)||Math.abs(x1-x2)>0.5||Math.abs(y1-y2)<40)continue;const cs=getComputedStyle(l);
if(String(cs.strokeDasharray||'none')!=='none')continue;if(!xs.some(x=>Math.abs(x-x1)<=1))xs.push(x1);}return xs;};
const axisMove=(svg,kind,e)=>{const list=items(svg);if(!list.length)return;const p=toSvg(svg,e.clientX,e.clientY);if(!p)return;
const boxes=list.map(el=>boxOf(svg,el));const plot=plotOf(svg,boxes);
if(p.x<plot.x0-8||p.x>plot.x1+8||p.y<plot.y0-8||p.y>plot.y1+8){clear(svg);return;}
const horiz=kind===nwChartKind.Bar&&nwIsHorizontalBars(boxes);
const pos=it=>horiz?it.b.cy:it.b.cx;
const groups=nwSplitPanels(nwGroupByX(list.map((el,i)=>({el:el,x:el.getAttribute('data-x'),v:el.getAttribute('data-y')||'',b:boxes[i]})).filter(it=>it.b)),pos);if(!groups.length)return;
const centers=groups.map(g=>g.items.reduce((s,it)=>s+pos(it),0)/g.items.length);const idx=nwNearestIndex(centers,horiz?p.y:p.x);const g=groups[idx];
const st=svg.__nwChart;if(st.key===g.key){placeTip(e.clientX,e.clientY);return;}clear(svg);st.key=g.key;active.add(svg);
const shown=nwDedupeItems(g.items);
const panelX0=nwPanelAxisX(st.axisXs||[],Math.min(...g.items.map(it=>it.b.x0)),plot.x0);
const cx=centers[idx];const ov=mk('g',{'data-nw-overlay':'','pointer-events':'none'});svg.appendChild(ov);
if(kind===nwChartKind.Bar){let band;
if(horiz){const gy0=Math.min(...g.items.map(it=>it.b.y0))-4,gy1=Math.max(...g.items.map(it=>it.b.y1))+4;
band=mk('rect',{'data-nw-overlay':'','pointer-events':'none',x:plot.x0,y:gy0,width:plot.x1-plot.x0,height:gy1-gy0});}
else{const gx0=Math.min(...g.items.map(it=>it.b.x0))-6,gx1=Math.max(...g.items.map(it=>it.b.x1))+6;
band=mk('rect',{'data-nw-overlay':'','pointer-events':'none',x:gx0,y:plot.y0,width:gx1-gx0,height:plot.y1-plot.y0});}
band.style.cssText='fill:var(--muted,#6e6960);opacity:.08';
const first=topChild(svg,g.items[0].el);if(first)svg.insertBefore(band,first);else svg.appendChild(band);
// Keep bar colors intact: dimming can make the maximum paler than the hovered ordinary bar.
}
else{dash(ov,cx,plot.y0,cx,plot.y1,'var(--muted,#6e6960)');
for(const it of g.items)if(it.el.tagName.toLowerCase()==='circle'){const r=Number(it.el.getAttribute('r'));if(r>0){remember(it.el,'r',it.el.getAttribute('r'));it.el.setAttribute('r',String(Math.round(r*1.5*10)/10));}}}
if(horiz){for(const it of shown)dash(ov,it.b.x1,it.b.cy,it.b.x1,plot.y1,colorOf(it.el));}
else{for(const it of shown){const right=it.el.getAttribute('data-axis')==='right';const circle=it.el.tagName.toLowerCase()==='circle';
const ax=it.b.cx,ay=circle?it.b.cy:it.b.y0;const color=colorOf(it.el);const axisX=right?plot.x1:panelX0;
dash(ov,axisX,ay,ax,ay,color);if(kind===nwChartKind.Bar)dash(ov,ax,ay,ax,plot.y1,color);
}}
showTip(g.x,shown.map(it=>rowOf(it.el)),e.clientX,e.clientY);};
const radarMove=(svg,e)=>{const list=items(svg);if(!list.length)return;const p=toSvg(svg,e.clientX,e.clientY);if(!p)return;
const boxes=list.map(el=>boxOf(svg,el));const plot=plotOf(svg,boxes);
if(p.x<plot.x0-8||p.x>plot.x1+8||p.y<plot.y0-8||p.y>plot.y1+8){clear(svg);return;}
let nearest=-1,dist=Infinity;for(let i=0;i<boxes.length;i++){const b=boxes[i];if(!b)continue;const d=(b.cx-p.x)**2+(b.cy-p.y)**2;if(d<dist){dist=d;nearest=i;}}
if(nearest<0){clear(svg);return;}const dimension=list[nearest].getAttribute('data-x');const st=svg.__nwChart;
if(st.key===dimension){placeTip(e.clientX,e.clientY);return;}clear(svg);st.key=dimension;active.add(svg);
showTip(dimension,list.filter(el=>el.getAttribute('data-x')===dimension).map(rowOf),e.clientX,e.clientY);};
const pieMove=(svg,e)=>{const target=e.target&&e.target.closest?e.target.closest('[data-x][data-y]'):null;if(!target||!svg.contains(target)){clear(svg);return;}
const st=svg.__nwChart;if(st.key===target){placeTip(e.clientX,e.clientY);return;}clear(svg);st.key=target;active.add(svg);
for(const el of items(svg)){if(el===target)continue;remember(el,'opacity',el.style.opacity);el.style.opacity='0.35';}
const cs=getComputedStyle(target);const sw=parseFloat(cs.strokeWidth);if(isPaint(cs.stroke)&&sw>2){remember(target,'stroke-width',target.style.strokeWidth);target.style.strokeWidth=String(Math.round(sw*1.2));}
const swap={label:target.getAttribute('data-x'),value:target.getAttribute('data-y'),pct:target.getAttribute('data-pct')};
for(const t of svg.querySelectorAll('[data-pie-center]')){const v=swap[t.getAttribute('data-pie-center')];if(!v)continue;remember(t,'text',t.textContent);t.textContent=v;}
showTip(target.getAttribute('data-x')||'',[rowOf(target)],e.clientX,e.clientY);};
const descOf=el=>{const dash=el.getAttribute('stroke-dasharray')||(el.style&&el.style.strokeDasharray)||'';
return{tag:el.tagName.toLowerCase(),pct:el.hasAttribute('data-pct'),dashed:!!dash&&!/^\\s*none\\s*$/i.test(dash)};};
// Older radar widgets may lack data-chart, and the drawing model sometimes mislabels one as
// "line". A radar is a set of closed polygons whose vertices sit on the annotated data points,
// at least two of which cover different series. Line charts can put an area polygon through
// their points too, but only one, so requiring two disjoint sets keeps those as line charts.
const radarSeriesPolygons=svg=>{const marks=items(svg).filter(el=>el.tagName.toLowerCase()==='circle');
if(new Set(marks.map(el=>el.getAttribute('data-x'))).size<3)return 0;const tol=4;const sets=[];
for(const poly of svg.querySelectorAll('polygon')){const coords=String(poly.getAttribute('points')||'').trim().split(/[\\s,]+/).map(Number);
if(coords.length<6||coords.length%2||!coords.every(Number.isFinite))continue;const used=new Set();let ok=true;
for(let i=0;i<coords.length&&ok;i+=2){const hit=marks.findIndex((el,k)=>!used.has(k)
&&Math.abs(Number(el.getAttribute('cx'))-coords[i])<=tol&&Math.abs(Number(el.getAttribute('cy'))-coords[i+1])<=tol);
if(hit<0)ok=false;else used.add(hit);}
if(ok)sets.push(used);}
let found=0;for(let i=0;i<sets.length;i++)if(!sets.some((s,j)=>j!==i&&[...sets[i]].every(k=>s.has(k))))found+=1;
return found;};
// Concentric regular polygon grids are a radar-only construction: a multi-series area chart
// has no such rings, so this stays false there.
const hasRadarGrid=svg=>{const centers=[];for(const poly of svg.querySelectorAll('polygon')){
const pts=nwPolyPoints(poly.getAttribute('points'));if(!pts)continue;const c=nwRegularCenter(pts);if(c)centers.push(c);}
return centers.some((c,i)=>centers.some((o,j)=>j!==i&&Math.hypot(o[0]-c[0],o[1]-c[1])<=2));};
// Same-dimension points of every series must lie on one ray through a shared centre.
const hasRadarCenter=svg=>{const marks=items(svg).filter(el=>el.tagName.toLowerCase()==='circle');
const groups=new Map();for(const el of marks){const x=el.getAttribute('data-x');const cx=Number(el.getAttribute('cx')),cy=Number(el.getAttribute('cy'));
if(!Number.isFinite(cx)||!Number.isFinite(cy))continue;if(!groups.has(x))groups.set(x,[]);groups.get(x).push([cx,cy]);}
if(groups.size<3)return false;return nwRadarCenter([...groups.values()].map(pts=>({pts})));};
const setup=svg=>{if(svg.__nwChart)return;const declared=(svg.getAttribute('data-chart')||'').trim().toLowerCase();
// Concentric regular polygon rings only exist on a radar. Without rings, require two series polygons
// on shared rays, so a line chart's single area polygon never flips the kind.
const radarGeom=hasRadarGrid(svg)||(radarSeriesPolygons(svg)>=2&&hasRadarCenter(svg));
const hint=radarGeom?nwChartKind.Radar:declared;
const kind=nwInferKind(hint,items(svg).map(descOf));if(!kind)return;
if(svg.getAttribute('data-chart')!==kind)svg.setAttribute('data-chart',kind);
svg.__nwChart={key:null,axisXs:verticalAxisXs(svg)};
for(const t of [...svg.querySelectorAll('title')]){if(t.parentNode===svg&&!svg.hasAttribute('aria-label')){const s=(t.textContent||'').trim();if(s)svg.setAttribute('aria-label',s);}t.remove();}
const move=e=>{if(kind===nwChartKind.Pie)pieMove(svg,e);else if(kind===nwChartKind.Radar)radarMove(svg,e);else axisMove(svg,kind,e);};
svg.addEventListener('pointermove',move);svg.addEventListener('pointerdown',move);svg.addEventListener('pointerleave',()=>clear(svg));};
const run=()=>{for(const svg of document.querySelectorAll('svg'))if(!(svg.parentElement&&svg.parentElement.closest('svg')))setup(svg);};
const clearAll=()=>{for(const svg of [...active])clear(svg);hideTip();};
addEventListener('DOMContentLoaded',run);addEventListener('load',run);addEventListener('blur',clearAll);
addEventListener('message',e=>{if(e.data&&e.data.type==='openclaw:widget-snapshot-request')clearAll();});
})();</script>`;

/** 单测入口：返回悬浮脚本里的纯函数源码。 */
export const CHART_HOVER_HELPERS_SOURCE = CHART_HOVER_HELPERS;

/**
 * 纯 SVG widget（引擎给 body 加 `svg-widget`）的显示尺寸：根 SVG viewBox 的宽高比，
 * 以及显示宽度上限（内联 `max-width:Npx` 优先，否则 viewBox 宽 —— 与上面的 cap 一致）。
 * 卡片据此在脚本上报高度前（或脚本被拦时）算出不留白的高度。不是纯 SVG 返回 null。
 */
export const readSvgWidgetAspect = (html: string): { width: number; height: number } | null => {
  if (!html || !/<body[^>]*\bclass="[^"]*\bsvg-widget\b/i.test(html)) return null;
  const svgTag = /<svg\b[^>]*>/i.exec(html.slice(html.search(/<body\b/i)))?.[0];
  if (!svgTag) return null;
  const viewBox = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(svgTag)?.[1];
  const parts = viewBox?.trim().split(/[\s,]+/).map(Number);
  if (!parts || parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) {
    return null;
  }
  const [, , vbWidth, vbHeight] = parts;
  const maxWidth = Number(/max-width\s*:\s*([\d.]+)px/i.exec(svgTag)?.[1]);
  const width = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : vbWidth;
  return { width, height: width * (vbHeight / vbWidth) };
};

/** 拼接别名声明，交给容器以 `<style>` 注入文档 `<head>`。 */
export const buildWidgetBaselineStyle = (): string => {
  const aliasBlock = COLOR_ALIASES
    .map(([alias, source]) => `${alias}:var(${source})`)
    .join(';');
  // 规范正文（resources/widget-guidelines）引用的 --viz-* 契约：
  // 语义别名随主题自动跟随，色阶按主题镜像翻转（见 VIZ_PALETTE 注释）。
  const vizBlock = [
    buildVizSemanticDeclarations(),
    buildVizRampDeclarations(),
  ].filter(Boolean).join(';');
  const vizDarkBlock = buildVizRampDarkDeclarations();
  return `:root{${aliasBlock};${vizBlock}}`
    + `[data-viz-theme="dark"]{${vizDarkBlock}}`
    + BASELINE_EXTRA_STYLES;
};

/**
 * `data-viz-theme` 属性维护（2026-12-03）。
 *
 * 规范正文按 `--viz-*` 写配色，色阶的深浅两套由上面的 CSS 按属性切换。属性由本脚本
 * 维护：先按浅色初始化，之后跟随父页面已经在发的 `openclaw:widget-theme` 消息
 * （`CanvasWidgetCard` 推送时带 `mode`）。这样模型只写一份颜色，主题切换自动生效。
 *
 * 在没有父窗口（单独打开文档）时不监听，保持浅色默认值。
 */
const VIZ_THEME_SCRIPT = `<script data-nextwork-widget-viz-theme>(()=>{
const set=m=>{document.documentElement.setAttribute('data-viz-theme',m==='dark'?'dark':'light');};
set('light');
if(!window.parent||window.parent===window)return;
addEventListener('message',event=>{
if(event.source!==window.parent)return;
const data=event.data;
if(data&&data.type==='openclaw:widget-theme'&&(data.mode==='light'||data.mode==='dark'))set(data.mode);
});})();</script>`;

/**
 * 把基线样式注入引擎产出的文档。
 *
 * 必须插在 `</head>` 之前：`WIDGET_BASE_STYLES` 在同一位置定义基础样式，
 * 放在其后才能覆盖变量默认值。文档结构异常时原样返回，不制造更坏的结果。
 */
export const injectWidgetBaseline = (html: string): string => {
  if (!html) return html;
  const styleTag = `<style data-nextwork-widget-baseline>${buildWidgetBaselineStyle()}</style>${VIZ_THEME_SCRIPT}${SVG_NO_UPSCALE_SCRIPT}${CHART_HOVER_SCRIPT}`;
  const headClose = html.lastIndexOf('</head>');
  if (headClose === -1) {
    return `${styleTag}${html}`;
  }
  return `${html.slice(0, headClose)}${styleTag}${html.slice(headClose)}`;
};

/**
 * 引擎 `WIDGET_THEME_TOKENS` 的完整清单（`wrap.ts` 的 themeBridge 只认这些键）。
 * 少一个键该令牌就不会被应用。
 */
export type WidgetThemeTokens = Record<string, string>;

const readVar = (styles: CSSStyleDeclaration, name: string): string => (
  styles.getPropertyValue(name).trim()
);

/**
 * 从应用当前主题推导 Widget 令牌。
 *
 * 在渲染容器（应用文档内）里读 `--lobster-*`，所以拿到的就是应用主题的真实值，
 * 再由引擎的 themeBridge 写进 iframe 的 `:root`。
 */
export const readWidgetThemeTokens = (): WidgetThemeTokens => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {};
  }
  const styles = getComputedStyle(document.documentElement);
  const pick = (...names: string[]): string => {
    for (const name of names) {
      const value = readVar(styles, name);
      if (value) return value;
    }
    return '';
  };

  const tokens: WidgetThemeTokens = {
    surface: pick('--lobster-background'),
    card: pick('--lobster-surface'),
    elevated: pick('--lobster-surface', '--lobster-surface-raised'),
    text: pick('--lobster-text-primary'),
    'text-strong': pick('--lobster-text-primary', '--lobster-foreground'),
    muted: pick('--lobster-text-secondary', '--lobster-text-muted'),
    border: pick('--lobster-border'),
    'border-strong': pick('--lobster-border', '--lobster-border-subtle'),
    accent: pick('--lobster-primary', '--lobster-accent'),
    'accent-fill': pick('--lobster-primary', '--lobster-accent'),
    'accent-fg': pick('--lobster-primary-foreground', '--lobster-accent-foreground'),
    ok: pick('--lobster-success'),
    warn: pick('--lobster-warning'),
    danger: pick('--lobster-destructive'),
    info: pick('--lobster-primary'),
    radius: pick('--lobster-radius'),
    'radius-full': '9999px',
    'scrollbar-size': '12px',
    'scrollbar-thumb-inset': '3px',
    'scrollbar-thumb': 'color-mix(in srgb, var(--muted) 32%, transparent)',
    'scrollbar-thumb-hover': 'color-mix(in srgb, var(--muted) 64%, transparent)',
    'font-body': pick('--font-body') || '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    'font-mono': pick('--font-mono') || 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  };
  // 空值不推：themeBridge 会把空串当成「移除该令牌」并回退到引擎内置调色板，
  // 那比保留上一次的主题更难看。
  return Object.fromEntries(
    Object.entries(tokens).filter(([, value]) => Boolean(value)),
  );
};

/** 应用主题当前是浅色还是深色（用于 iframe 的 `color-scheme`）。 */
export const resolveWidgetColorScheme = (): 'light' | 'dark' => {
  if (typeof document === 'undefined') return 'light';
  const root = document.documentElement;
  if (root.classList.contains('dark')) return 'dark';
  const themed = root.dataset.theme ?? '';
  return /dark/i.test(themed) ? 'dark' : 'light';
};

/** 应用切换默认主题时派发的事件名（`services/theme.ts` 的 `ThemeServiceEvent.DefaultChanged`）。 */
export const WIDGET_THEME_EVENT = 'lobster-default-theme-changed';
