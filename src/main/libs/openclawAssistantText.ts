import { parseAssistantInlineThinking } from './assistantVisibleText';

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
);

const collectTextChunks = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const parsed = parseAssistantInlineThinking(value);
    return parsed.visibleText ? [parsed.visibleText] : [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTextChunks(item));
  }

  if (!isRecord(value)) {
    return [];
  }

  const chunks: string[] = [];
  if (typeof value.text === 'string') {
    const text = parseAssistantInlineThinking(value.text).visibleText;
    if (text) {
      chunks.push(text);
    }
  }
  if (typeof value.output_text === 'string') {
    const text = parseAssistantInlineThinking(value.output_text).visibleText;
    if (text) {
      chunks.push(text);
    }
  }
  // Skip thinking blocks from regular text (handled by collectThinkingChunks)

  if (value.content !== undefined) {
    chunks.push(...collectTextChunks(value.content));
  }
  if (value.parts !== undefined) {
    chunks.push(...collectTextChunks(value.parts));
  }
  if (value.candidates !== undefined) {
    chunks.push(...collectTextChunks(value.candidates));
  }
  if (value.response !== undefined) {
    chunks.push(...collectTextChunks(value.response));
  }

  return chunks;
};

const collectThinkingChunks = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const thinking = parseAssistantInlineThinking(value).thinkingText;
    return thinking ? [thinking] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectThinkingChunks(item));
  }
  if (!isRecord(value)) return [];

  const chunks: string[] = [];
  if (typeof value.text === 'string') {
    const thinking = parseAssistantInlineThinking(value.text).thinkingText;
    if (thinking) {
      chunks.push(thinking);
    }
  }
  if (typeof value.output_text === 'string') {
    const thinking = parseAssistantInlineThinking(value.output_text).thinkingText;
    if (thinking) {
      chunks.push(thinking);
    }
  }
  if (value.type === 'thinking' && typeof value.thinking === 'string') {
    const thinking = value.thinking.trim();
    if (thinking) {
      chunks.push(thinking);
    }
  }
  for (const key of ['reasoning_content', 'reasoning', 'reasoning_text'] as const) {
    if (typeof value[key] === 'string') {
      const thinking = value[key].trim();
      if (thinking) {
        chunks.push(thinking);
      }
    }
  }
  if (value.content !== undefined) {
    chunks.push(...collectThinkingChunks(value.content));
  }
  if (value.parts !== undefined) {
    chunks.push(...collectThinkingChunks(value.parts));
  }
  if (value.candidates !== undefined) {
    chunks.push(...collectThinkingChunks(value.candidates));
  }
  if (value.response !== undefined) {
    chunks.push(...collectThinkingChunks(value.response));
  }
  return chunks;
};

export function extractOpenClawAssistantStreamText(payload: unknown): string {
  const chunks = collectTextChunks(payload);
  return chunks.join('\n').trim();
}

export function extractOpenClawAssistantStreamDelta(payload: unknown): string {
  if (!isRecord(payload)) return '';
  return typeof payload.delta === 'string' ? payload.delta : '';
}

export function extractOpenClawAssistantStreamParts(payload: unknown): { text: string; thinking: string } {
  const textChunks = collectTextChunks(payload);
  const thinkingChunks = collectThinkingChunks(payload);
  return {
    text: textChunks.join('\n').trim(),
    thinking: thinkingChunks.join('\n\n').trim(),
  };
}

/**
 * 剥掉模型以正文 XML 形式泄漏的工具调用。
 *
 * MiniMax-M2.5 在工具语境下会把调用写成正文 XML，而不走结构化 tool_calls：
 *
 *     <invoke name="web_search">
 *     <parameter name="query">北京天气</parameter>
 *     </invoke>
 *     </minimax:tool_call>
 *
 * 引擎认得这段：sanitizeUserFacingText 会把它整段剥掉（对应
 * assistant-visible-text.ts 的 stripMinimaxToolCallXml），所以 chat.final 里的
 * 正文是空的 —— 2026-10-12 那轮定时任务每轮都是 finalTextLen=0。
 *
 * 但 chat.history 给的是**原始 transcript**，原文还在里面。syncFinalAssistantWithHistory
 * 拿它兜底当最终正文，就等于把引擎判为「不可见」的工具调用捞回来落库。界面上于是
 * 出现 `</minimax:tool_call>` 这种残留：`<invoke>` / `<parameter>` 恰好是合法 HTML
 * 标签名，被 rehype-raw 当元素渲染并隐掉，只剩名字里带冒号的那个闭合标签漏成文本
 * （2026-10-12 用户截图里那条「北京天气 今天 2026年10月12日 </minimax:tool_call>」）。
 *
 * 只剥明确是工具调用的形态，没匹配到就原样返回 —— 误删正文比漏删更糟。
 */
const TOOL_CALL_XML_QUICK_RE =
  /minimax:tool_call|<\/?(?:antml:)?(?:invoke|function_calls?|tool_calls?)\b/i;
const TOOL_CALL_XML_RE =
  /<(?:antml:)?invoke\b[^>]*>[\s\S]*?<\/(?:antml:)?invoke>|<\/?(?:minimax:tool_call|antml:invoke|antml:parameter|tool_call|tool_calls|function_calls?)\b[^>]*>/gi;

/**
 * 代码区（围栏块与行内 code）。里面的工具调用字样是用户要看的示例 —— 引擎侧
 * 同名的 stripMinimaxToolCallXml 也拿 findCodeRegions 做这层保护，这里对齐它。
 */
const findAssistantCodeRegions = (text: string): Array<[number, number]> => {
  const regions: Array<[number, number]> = [];
  for (const pattern of [/```[\s\S]*?```/g, /~~~[\s\S]*?~~~/g, /`[^`\n]*`/g]) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      regions.push([start, start + match[0].length]);
    }
  }
  return regions;
};

export function stripToolCallXmlFromAssistantText(text: string): string {
  if (!text || !TOOL_CALL_XML_QUICK_RE.test(text)) return text;
  const codeRegions = findAssistantCodeRegions(text);
  const isInsideCode = (index: number): boolean =>
    codeRegions.some(([start, end]) => index >= start && index < end);

  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(TOOL_CALL_XML_RE)) {
    const start = match.index ?? 0;
    if (isInsideCode(start)) continue;
    result += text.slice(cursor, start);
    cursor = start + match[0].length;
  }
  result += text.slice(cursor);
  return result.trim();
}
