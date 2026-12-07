/**
 * 出图后程序规整文字写法（2026-11-23）。
 *
 * 现场（会话 1ed12a7d，Transformer 架构图）：出图模型把外层 `<g>` 的样式写成
 * `style="…;text-anchor="middle"`——把 HTML 属性的 `="` 语法混进了 CSS 声明。浏览器会
 * 丢弃这条坏掉的声明，该分组里的文字退回默认左对齐，于是同一张图里一半节点文字居中、
 * 一半从节点中心往右写、顶到边框外。历史 402 张图里有 9 张（2.2%）是同一种写法，全部是
 * `text-anchor="…"` 或 `dominant-baseline="…"` 被写进了 style。
 *
 * 这类问题模型自己改不干净（再画一次大概率还是同样习惯），程序改一个字符就好、零耗时：
 *   - 只处理 style 属性里「`名称="值"`」这一种明确写坏的形态，改写成 `名称:值`；
 *   - 只认文字排版相关的属性白名单，不碰其他声明；
 *   - 值取原来的字面值，不猜测、不补缺失的居中（缺失与否取决于设计意图，交给校验）。
 */

export type TextNormalizeResult = {
  code: string;
  /** 被修正的声明个数。 */
  fixed: number;
};

/** 只修这些文字排版属性：写坏了影响的是对齐 / 基线 / 字号 / 字重，不涉及配色等。 */
const TEXT_STYLE_PROPS = ['text-anchor', 'dominant-baseline', 'font-size', 'font-weight', 'font-family'] as const;

const PROP_ALTERNATION = TEXT_STYLE_PROPS.join('|');

/**
 * style 属性里写坏的声明形态：`…;text-anchor="middle"`。
 * 浏览器把 `="` 之后的引号当成 style 属性的收尾，所以这个引号有两种身份：
 *   - 后面紧跟 `;`（还有后续声明，如 `;text-anchor="middle";fill:red"`）：它只是多出来的，丢掉；
 *   - 后面是别的属性或标签结尾（`…;text-anchor="middle" transform="…"`）：它就是 style 的收尾引号，保留。
 * 先处理「后面跟 `;`」的，再处理剩下的，这样同一个 style 里连着写坏多条也能一次修完。
 */
const BROKEN_FOLLOWED_BY_SEMICOLON_RE = new RegExp(`;(${PROP_ALTERNATION})\\s*=\\s*"([^";]*)"(?=;)`, 'gi');
const BROKEN_AT_END_RE = new RegExp(`;(${PROP_ALTERNATION})\\s*=\\s*"([^";]*)"`, 'gi');
/**
 * 另一种写坏法（2026-11-30 诊断包 ab1cc7b3「耳机选购筛选链路」）：开了引号却没闭合，后面的声明接着
 * 写进去了 —— `…;text-anchor="middle;dominant-baseline:central">`。浏览器把 `="` 的引号当成 style 的
 * 收尾，居中和基线两条声明一起丢，「是 / 否」标签全部左对齐、偏离出边。去掉那个引号、`=` 改 `:`，
 * 后面的声明与 style 原本的收尾引号保持不动。只在后面紧跟一条 `名称:值` 声明时才改。
 */
const BROKEN_UNCLOSED_RE = new RegExp(`;(${PROP_ALTERNATION})\\s*=\\s*"([^";\\s]+);(?=\\s*[a-z-]+\\s*:[^"]*")`, 'gi');

/** 只在 style="…" 之后的片段里改，标签前面的独立属性（如 `text-anchor="middle"`）不动。 */
const fixTag = (tag: string): { tag: string; fixed: number } => {
  const styleStart = tag.search(/\bstyle\s*=\s*"/i);
  if (styleStart < 0) return { tag, fixed: 0 };
  const head = tag.slice(0, styleStart);
  let tail = tag.slice(styleStart);
  let fixed = 0;
  tail = tail.replace(BROKEN_UNCLOSED_RE, (_whole, prop: string, value: string) => {
    fixed += 1;
    return `;${prop}:${value};`;
  });
  tail = tail.replace(BROKEN_FOLLOWED_BY_SEMICOLON_RE, (_whole, prop: string, value: string) => {
    fixed += 1;
    return `;${prop}:${value}`;
  });
  tail = tail.replace(BROKEN_AT_END_RE, (_whole, prop: string, value: string) => {
    fixed += 1;
    return `;${prop}:${value}"`;
  });
  return fixed === 0 ? { tag, fixed: 0 } : { tag: head + tail, fixed };
};

/**
 * 规整 widget 代码里所有 SVG 标签的 style 声明。不是 SVG、或没有写坏的声明时原样返回。
 */
export const normalizeWidgetText = (widgetCode: string): TextNormalizeResult => {
  let fixed = 0;
  const code = widgetCode.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => svg.replace(/<(?:g|text|tspan)\b[^>]*>/gi, (tag) => {
    const result = fixTag(tag);
    fixed += result.fixed;
    return result.tag;
  }));
  return { code, fixed };
};
