/**
 * 结尾装饰横线的展示侧剥离。
 *
 * 背景:用户的任务正文只写了「推送完成给我一个完成的标语及符号,整体看着美观大方」,
 * 一个字的要求里没有「画一条横线」—— 横线是模型自己加的。客户机 2026-11-05 实报
 * (诊断包 7e16bbaf / 会话标题「[定时] 娱乐新闻推荐」),尾部原文长这样:
 *
 *     ---
 *     <div align="center">
 *     ✨ ═══════════════════════════ ✨
 *     🎉 **今日推荐已完成** 🎉
 *     ✨ ═══════════════════════════ ✨
 *     </div>
 *
 * 前半截 markdown 的 `---` 渲染成 `<hr>`,后半截是 `rehype-raw` 原样输出的居中 div,
 * 模型手打的全角框线 `═══` 也一起渲染出来 —— 叠在一起就是用户截图里那条突兀的横线。
 *
 * 要保住的东西:标语本身正是用户要求的那句「完成的标语及符号」,**必须留**。
 * 所以要剥的只是**纯装饰行**(除线条/emoji/零星标点外空无一物的行),任何含
 * 汉字、字母、数字的行一律不动 —— 措辞再短也是内容。
 *
 * 口径:
 *  1. 只从**末尾**往回扫。中途遇到实质内容立刻收手,正文里的分隔线不碰。
 *  2. 代码围栏内的行不判 —— `=======` 在代码里可能是注释分隔,不是装饰。
 *  3. `<div align="center">` 这类块内的**短行**允许跳过(标语就在这个位置),但整段
 *     扫描必须真的删到至少一行装饰才算数;纯标语块没有任何装饰就原样返回。
 *  4. 剥空了退回原文 —— 宁可留一条线,不能把整条回复吃没。
 *
 * 处置口径同其他 cron 展示侧清洗:只改展示,不回写历史消息。
 */

/** 线条类字符:框线、破折号、等号、下划线、星号。 */
const LINE_CHARS = /[═─━▁▔﹏⎯╌╍╴╵╶╷‐‑‒–—―~〜=＝\-_＿*＊]/gu;

/**
 * 整行只由空白 + 线条 + emoji + 零星标点组成 —— 把这些都去掉后空无一物。
 * 只要行里出现一个汉字/字母/数字,`DECOR_ONLY_RE` 就会失配,该行被当成内容保留。
 */
const DECOR_ONLY_RE =
  /^[\s\p{Extended_Pictographic}═─━▁▔﹏⎯╌╍╴╵╶╷‐‑‒–—―~〜=＝\-_＿*＊•·※✦✧⋆✢✣✤✥❋❃❉|│┃,，.。]+$/u;

/** 独立的 HTML 标签行:`<div align="center">`、`</div>`、`<br>` 之类。 */
const HTML_TAG_ONLY_RE = /^\s*<\/?[a-zA-Z][^<>]*>\s*$/;

/** 块级容器收口标签(只认 div,够了)。 */
const HTML_CLOSE_DIV_RE = /^\s*<\/div\s*>\s*$/i;

/**
 * 装饰行判据:整行无实质内容,**且**线条字符至少三个。
 * 三个是下限不是随手取的 —— 单个 `-`、`—`、`·` 是正文里的正常标点(列表符号、
 * 破折号、间隔点),只有成串的才叫「画的线」。
 */
function isDecorLine(line: string): boolean {
  if (!DECOR_ONLY_RE.test(line)) return false;
  const hits = line.match(LINE_CHARS);
  return !!hits && hits.length >= 3;
}

/**
 * 装饰块内的标语行:短,且不像 markdown 结构(标题/列表/引用/表格)。
 * 这个「允许跳过」只对 `</div>` 到 `<div>` 之间的行生效,不会波及正文。
 */
function isShortCaption(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 60) return false;
  return !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/.test(trimmed);
}

/**
 * 标出代码围栏覆盖的行(含围栏自身)。
 * 语言标记、缩进都不管,只认三反引号 / 三波浪号开闭 —— 和 markdown 解析器一致。
 */
function markFencedLines(lines: string[]): boolean[] {
  const inFence = new Array<boolean>(lines.length).fill(false);
  let fenceChar: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const marker = /^(`{3,}|~{3,})/.exec(lines[i].trim())?.[1] ?? null;
    if (marker) {
      if (fenceChar === null) {
        fenceChar = marker[0];
        inFence[i] = true;
        continue;
      }
      if (marker[0] === fenceChar) {
        inFence[i] = true;
        fenceChar = null;
        continue;
      }
    }
    inFence[i] = fenceChar !== null;
  }
  return inFence;
}

/**
 * 剥掉回复结尾的纯装饰横线。幂等;不含装饰行的文本原样返回。
 */
export function stripTrailingDecorativeRules(text: string): string {
  if (!text) return text;

  const lines = text.split('\n');
  const inFence = markFencedLines(lines);

  const removals = new Set<number>();
  let insideDiv = false;
  let sawDecor = false;

  for (let cursor = lines.length - 1; cursor >= 0; cursor -= 1) {
    if (inFence[cursor]) break;
    const line = lines[cursor];

    if (line.trim() === '') continue;
    if (isDecorLine(line)) {
      removals.add(cursor);
      sawDecor = true;
      continue;
    }
    if (HTML_CLOSE_DIV_RE.test(line)) {
      insideDiv = true;
      continue;
    }
    if (HTML_TAG_ONLY_RE.test(line)) {
      // `<div ...>`:收口装饰块。其它标签行(`<br>` 等)纯透明。
      if (insideDiv) insideDiv = false;
      continue;
    }
    if (insideDiv && isShortCaption(line)) continue;
    break;
  }

  // 装饰块里一行装饰都没有 —— 那是纯标语或正文,一个字节都不动。
  if (!sawDecor) return text;

  const next = lines
    .filter((_, index) => !removals.has(index))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trimEnd();

  return next || text;
}
