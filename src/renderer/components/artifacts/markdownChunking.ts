/**
 * Markdown 分块（虚拟化渲染用）。
 *
 * 2026-11-18 生产事故（会话 5c460627）：3.1MB / 11 万行 md 点开预览，
 * ReactMarkdown 全量 parse + commit 把渲染主线程打成 UNRESPONSIVE。
 * 解法与上游 ui/src/components/file-preview-modal.ts 的 .code-chunk 思路同构
 * （按块切分 + 视口外不渲染），但这里保留 markdown 语义渲染：切块发生在
 * **安全边界**上，每块独立过 ReactMarkdown，拼起来与整篇渲染等价。
 *
 * 安全边界规则（状态机保证，缺一不可）：
 * - fenced code（``` / ~~~）：开闭之间绝不切；
 * - display math（块级 `$$` … `$$`）：开闭之间绝不切；
 * - 块级 HTML 容器（`<div>` … `</div>`，含 <table>/<details> 等）：标签未
 *   配平前绝不切——否则 rehype-raw 会把每块各自补上闭合标签，渲染成两截；
 * - 引用式链接定义（`[label]: url`）：整篇收集后注入每一块，否则定义落在
 *   别的块里时该块的 `[text][label]` 退化成字面量；
 * - 其余只在「顶层空行」处切块：CommonMark 段落边界，表格（内部无空行）、
 *   列表、引用条不会被腰斩。
 */

export interface MarkdownChunkSplitOptions {
  /** 每块目标行数上限。 */
  maxLines: number;
  /** 每块字节上限（长行表格保险丝）。 */
  maxBytes: number;
}

export const DEFAULT_MARKDOWN_CHUNK_SPLIT: MarkdownChunkSplitOptions = {
  maxLines: 128,
  maxBytes: 24 * 1024,
};

const FENCE_RE = /^ {0,3}(?:```|~~~)/;
const MATH_DELIMITER_RE = /^ {0,3}\$\$/;
const HTML_OPEN_RE = /^ {0,3}<([a-zA-Z][\w-]*)/;
const HTML_CLOSE_RE = /^ {0,3}<\/([a-zA-Z][\w-]*)\s*>/;
/** 引用式链接定义：`[label]: url` / `[label]: url "title"`。 */
const REFERENCE_DEFINITION_RE = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/;

/**
 * 需要配平才能切块的块级容器标签。只收容器：`<br>`/`<img>` 这类空元素
 * 自己闭合，不该把后续内容吸进同一个块。
 */
const HTML_CONTAINER_TAGS = new Set([
  'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'ul', 'ol', 'details', 'summary', 'blockquote', 'pre',
  'section', 'article', 'center', 'font', 'style', 'svg', 'math',
]);

interface LineScanState {
  inFence: boolean;
  mathOpen: boolean;
  htmlDepth: number;
}

const isBlank = (line: string): boolean => line.trim() === '';

/** 判断该行是否开启/关闭一个块级 HTML 容器；返回 null 表示与 HTML 无关。 */
function htmlContainerDelta(line: string): number | null {
  const closeMatch = HTML_CLOSE_RE.exec(line);
  if (closeMatch && HTML_CONTAINER_TAGS.has(closeMatch[1].toLowerCase())) {
    return -1;
  }
  const openMatch = HTML_OPEN_RE.exec(line);
  if (openMatch && HTML_CONTAINER_TAGS.has(openMatch[1].toLowerCase())) {
    // 同一行内闭合（`<div>text</div>`）或自闭合（`<div/>`）不改变深度。
    if (new RegExp(`</${openMatch[1]}\\s*>`, 'i').test(line) || /\/>\s*$/.test(line)) {
      return 0;
    }
    return 1;
  }
  return null;
}

/**
 * 逐行扫描，产出「顶层块」的行区间 [start, end)（end 不含块后的空行），
 * 同时收集顶层引用式链接定义的行号。
 */
function scanTopLevelBlocks(
  lines: string[],
  definitionLines: Set<number>,
): Array<{ start: number; end: number }> {
  const state: LineScanState = { inFence: false, mathOpen: false, htmlDepth: 0 };
  const blocks: Array<{ start: number; end: number }> = [];
  let start = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (state.inFence) {
      if (FENCE_RE.test(line)) state.inFence = false;
      continue;
    }
    if (state.mathOpen) {
      if (MATH_DELIMITER_RE.test(line) && line.trim().replace(/\s+$/, '').length <= 2) {
        state.mathOpen = false;
      }
      continue;
    }

    const htmlDelta = htmlContainerDelta(line);
    if (htmlDelta !== null) {
      state.htmlDepth = Math.max(0, state.htmlDepth + htmlDelta);
      if (start === -1) start = i;
      continue;
    }

    if (FENCE_RE.test(line)) {
      state.inFence = true;
      if (start === -1) start = i;
      continue;
    }
    if (MATH_DELIMITER_RE.test(line)) {
      const trimmed = line.trim();
      // 单行 `$$…$$` 自己闭合，不进入数学块状态。
      if (!(trimmed.length > 2 && trimmed.endsWith('$$'))) {
        state.mathOpen = true;
      }
      if (start === -1) start = i;
      continue;
    }

    if (isBlank(line)) {
      if (start !== -1) {
        blocks.push({ start, end: i });
        start = -1;
      }
      continue;
    }

    if (start === -1) start = i;
    if (state.htmlDepth === 0 && REFERENCE_DEFINITION_RE.test(line)) {
      definitionLines.add(i);
    }
  }

  if (start !== -1) blocks.push({ start, end: lines.length });
  return blocks;
}

/**
 * 把 markdown 切成可独立渲染的块。聚合相邻顶层块直到触及 maxLines/maxBytes，
 * 已触及后遇到下一个顶层块即开新块（保证单块不超限，除不可切的巨型 fence）。
 */
export function splitMarkdownIntoChunks(
  markdown: string,
  options: MarkdownChunkSplitOptions = DEFAULT_MARKDOWN_CHUNK_SPLIT,
): string[] {
  if (!markdown) return [];
  const lines = markdown.split('\n');
  const definitionLines = new Set<number>();

  // 第一遍：找出所有引用式链接定义（整篇注入每一块）。
  // 先扫描定义需要知道哪些行处在 fence/math/html 内，因此复用同一状态机。
  const blocks = scanTopLevelBlocks(lines, definitionLines);
  const definitions = [...definitionLines]
    .sort((a, b) => a - b)
    .map(index => lines[index].trim());
  const definitionPrefix = definitions.length > 0 ? `${definitions.join('\n')}\n\n` : '';

  const sliceBlock = (block: { start: number; end: number }): string => {
    const kept: string[] = [];
    for (let i = block.start; i < block.end; i += 1) {
      if (!definitionLines.has(i)) kept.push(lines[i]);
    }
    return kept.join('\n');
  };

  const chunks: string[] = [];
  let currentStartBlock = -1;
  let currentLines = 0;
  let currentBytes = 0;

  const flush = (endBlockIndexExclusive: number): void => {
    if (currentStartBlock === -1) return;
    const body = blocks
      .slice(currentStartBlock, endBlockIndexExclusive)
      .map(sliceBlock)
      .filter(chunk => chunk.trim() !== '')
      .join('\n\n');
    if (body.trim() !== '') chunks.push(definitionPrefix + body);
    currentStartBlock = -1;
    currentLines = 0;
    currentBytes = 0;
  };

  blocks.forEach((block, index) => {
    const blockLines = block.end - block.start;
    const blockBytes = block.end - block.start === 0 ? 0 : lines.slice(block.start, block.end).join('\n').length;
    const fits = currentStartBlock !== -1
      && currentLines + blockLines <= options.maxLines
      && currentBytes + blockBytes <= options.maxBytes;
    if (fits) {
      currentLines += blockLines;
      currentBytes += blockBytes;
      return;
    }
    flush(index);
    currentStartBlock = index;
    currentLines = blockLines;
    currentBytes = blockBytes;
  });
  flush(blocks.length);

  return chunks;
}
