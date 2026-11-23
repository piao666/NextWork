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

/** 引擎基础样式里没有、但设计规范依赖的类。 */
const BASELINE_EXTRA_STYLES = `
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}
html,body{background:transparent}
body>svg,body>div>svg{display:block;margin-left:auto;margin-right:auto;max-width:min(100%,760px);height:auto}
html:has(>body.svg-widget),body.svg-widget{overflow:hidden}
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
const run=()=>{for(const el of roots()){lines(el);fit(el);cap(el);}};
run();addEventListener('DOMContentLoaded',run);addEventListener('load',run);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(run);
})();</script>`;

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
  return `:root{${aliasBlock}}${BASELINE_EXTRA_STYLES}`;
};

/**
 * 把基线样式注入引擎产出的文档。
 *
 * 必须插在 `</head>` 之前：`WIDGET_BASE_STYLES` 在同一位置定义基础样式，
 * 放在其后才能覆盖变量默认值。文档结构异常时原样返回，不制造更坏的结果。
 */
export const injectWidgetBaseline = (html: string): string => {
  if (!html) return html;
  const styleTag = `<style data-nextwork-widget-baseline>${buildWidgetBaselineStyle()}</style>${SVG_NO_UPSCALE_SCRIPT}`;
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
