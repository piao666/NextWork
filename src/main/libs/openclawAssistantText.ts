import { parseAssistantInlineThinking } from './assistantVisibleText';
import { stripModelStopMarkerTail } from '../../shared/branding/modelStopMarkers';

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
 *
 * ⚠️ 成对块**必须连块内正文一起吞**。老版正则只把 `<invoke>…</invoke>` 列进「整段吞」
 * 那一支，`<tool_call>` 落在只删标签那一支 —— 于是 `<tool_call>{json}</tool_call>` 被
 * 脱壳成光秃秃的 JSON 摆到用户面前（2026-10-26 客户机 kimi-k2.6 复现：模型把 ask_user
 * 写成正文文本，`stripToolCallXmlTags` 会整段吞、本函数只删壳，两边行为不一致）。
 * 引擎侧同名实现是 stripToolCallXmlTags，改这里时对着它对齐。
 */
const TOOL_CALL_XML_QUICK_RE =
  /minimax:tool_call|<\/?(?:antml:)?(?:invoke|function_calls?|tool_calls?)\b/i;
const TOOL_CALL_BLOCK_TAG = '(?:antml:)?(?:invoke|tool_calls?|function_calls?)';
const TOOL_CALL_XML_RE = new RegExp(
  [
    // 成对块（含块内载荷）整段吞。
    `<\\s*${TOOL_CALL_BLOCK_TAG}\\b[^>]*>[\\s\\S]*?<\\s*/\\s*${TOOL_CALL_BLOCK_TAG}\\s*>`,
    // 没配成对的那一侧，以及 minimax 那种只有闭合壳的残渣。
    `</?\\s*(?:minimax:tool_call|antml:invoke|antml:parameter|${TOOL_CALL_BLOCK_TAG})\\b[^>]*>`,
  ].join('|'),
  'gi',
);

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
  // 先剥模型泄出的 RL 停止标记（<PUNISH_STOP>，见 modelStopMarkers.ts 文件头）。
  // 必须放在下面的 quick-re 短路之前：停止标记文本不含工具调用字样，短路会
  // 把它原样放过。放在这里意味着正文五条来路、thinking、子代理、cron 回灌
  // 全部被盖住 —— 这些来路全都汇到本函数。
  // 短路分支保持「干净文本原样返回」的既有行为，不加 trim。
  // 方括号形态的 ask_user 也在 quick-re 短路之前剥：它不带任何 XML 标签（见
  // findBracketAskUserCalls 的现场注释）。没命中时原样透传，不影响下面的既有行为。
  const source = stripBracketAskUserCalls(stripModelStopMarkerTail(text));
  if (!source || !TOOL_CALL_XML_QUICK_RE.test(source)) return source;
  const codeRegions = findAssistantCodeRegions(source);
  const isInsideCode = (index: number): boolean =>
    codeRegions.some(([start, end]) => index >= start && index < end);

  let result = '';
  let cursor = 0;
  for (const match of source.matchAll(TOOL_CALL_XML_RE)) {
    const start = match.index ?? 0;
    if (isInsideCode(start)) continue;
    result += source.slice(cursor, start);
    cursor = start + match[0].length;
  }
  result += source.slice(cursor);
  return result.trim();
}

/**
 * 模型把 `ask_user` 写成正文文本时，从这里把那次提问**捞回来**。
 *
 * 现场（2026-10-26 客户机 `存储选型-a67854f1`，Mac / 1.0.4 / kimi-k2.6）：
 *
 *     <tool_call>
 *     {"tool_name": "ask_user", "args": {"questions": [{"id": …, "header": …,
 *      "question": …, "options": [{"label": …, "description": …}]}]}}
 *     </tool_call>
 *
 * 引擎认得这个形态（`detectToolCallShapedText` 也报出了 toolName），但只 warn 一句
 * 「treating it as text」就放过了 —— 它那边的 DSML recoverer 只对
 * `compat.thinkingFormat === "deepseek"` 开，且只认带竖线的 `|DSML|` 标记，这条
 * 裸 `<tool_call>` 不匹配。于是 assistant 消息只带一个 text block、toolCalls=0，
 * 客户端把正文一剥，用户就只看到「我需要确认几个关键点：」后面一片空白。
 *
 * 所以这里把 questions 原样取出来，交给渲染层弹成真正的提问卡片 —— 题面字段与
 * `parseQuestionItems` 的契约逐字一致（id / header / question / options[{label,
 * description}]），不需要做任何转译。
 *
 * 判据从严：只认**标签包裹**的 JSON、工具名必须精确是 `ask_user`，且 questions 是
 * 非空数组、每项都带 question 字符串。正文里合法聊到这段格式的（围栏代码块）不碰。
 * 认不出就返回 null，由调用方照常走「整段剥掉」—— 误弹一张假卡片比漏弹更糟。
 */
const ASK_USER_TOOL_NAMES = new Set(['ask_user', 'askuserquestion']);

const READ_ASK_USER_TOOL_NAME_KEYS = ['tool_name', 'name', 'tool', 'function_name'] as const;
const READ_ASK_USER_ARGS_KEYS = ['args', 'arguments', 'input', 'parameters'] as const;

const asPlainRecord = (value: unknown): Record<string, unknown> | null =>
  (value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null);

const readAskUserToolName = (value: Record<string, unknown>): string => {
  for (const key of READ_ASK_USER_TOOL_NAME_KEYS) {
    const raw = value[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim().toLowerCase();
  }
  const nested = asPlainRecord(value.function);
  if (nested && typeof nested.name === 'string' && nested.name.trim()) {
    return nested.name.trim().toLowerCase();
  }
  return '';
};

const readAskUserArgs = (value: Record<string, unknown>): Record<string, unknown> | null => {
  for (const key of READ_ASK_USER_ARGS_KEYS) {
    const raw = value[key];
    const direct = asPlainRecord(raw);
    if (direct) return direct;
    // OpenAI 风格会把参数再序列化一层字符串。
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = asPlainRecord(JSON.parse(raw));
        if (parsed) return parsed;
      } catch { /* 不是 JSON 串就继续找下一个键 */ }
    }
  }
  const nested = asPlainRecord(value.function);
  return nested ? readAskUserArgs(nested) : null;
};

/** questions 必须是「能渲染成卡片」的形状，否则宁可不当成一次提问。 */
const isRenderableQuestions = (value: unknown): value is Record<string, unknown>[] => {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every((item) => {
    const record = asPlainRecord(item);
    // ⚠️ 不能用 `Boolean(record) && …`：`Boolean()` 不是类型守卫，TS 不会据此把 `null`
    // 从 `record` 上摘掉（TS18047，2026-10-26 让 mac 打包挂在 `tsc` 这一步）。
    if (!record) return false;
    return typeof record.question === 'string' && record.question.trim() !== '';
  });
};

/** 标签内可能只有 JSON，也可能前后带一句说明 —— 退一步取最外层的 `{…}`。 */
const parseAskUserCallJson = (payload: string): Record<string, unknown> | null => {
  const trimmed = payload.trim();
  if (!trimmed) return null;
  try {
    return asPlainRecord(JSON.parse(trimmed));
  } catch { /* 落到下面的截取 */ }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return asPlainRecord(JSON.parse(trimmed.slice(start, end + 1)));
  } catch {
    return null;
  }
};

const ASK_USER_CALL_BLOCK_RE = new RegExp(
  `<\\s*${TOOL_CALL_BLOCK_TAG}\\b[^>]*>([\\s\\S]*?)<\\s*/\\s*${TOOL_CALL_BLOCK_TAG}\\s*>`,
  'gi',
);

/**
 * 方括号形态：模型把 `ask_user` 写成正文里的 `[ask_user questions: [...]]`。
 *
 * 现场（2026-11-23 会话 32a54bb4，deepseek-v4.1-flash-1017，thinking=low）：
 *
 *     [ask_user questions: [{"id":"line_type","header":"折线口径","question":"…",
 *      "options":[{"label":"…","description":"…"}, …]}
 *
 * 工具本轮是直接暴露给模型的、系统提示也写明了工具名，模型 thinking 里也写着「用 ask_user
 * 问一个问题……用卡片」，但这一跳 stopReason=stop、零 toolCall，调用被写成了正文。很可能
 * 是在模仿同会话前几跳 show_widget 要求的 `[embed ref="…" /]` 方括号标记。引擎的
 * detectToolCallShapedText 不认这种形态（日志里连 "looks like a tool call" 都没有），
 * 标签形态的捞回（ASK_USER_CALL_BLOCK_RE）也不认，于是原样漏到界面。
 *
 * 注意现场的 JSON **自己就是残缺的**：外层数组少一个 `]`，方括号壳也没闭合。所以这里
 * 按括号栈扫描，只在「扫到文本末尾、且不在字符串里」时补齐缺的闭合符 —— 中途括号错配
 * 一律放弃。判据同标签形态一样从严：工具名必须精确是 ask_user / AskUserQuestion，questions
 * 必须能渲染成卡片；围栏与行内 code 里的不碰。
 */
const BRACKET_ASK_USER_HEAD_RE =
  /\[\s*(?:ask_user|askuserquestion)\b\s*(?:(?:questions|args|arguments|input)\s*)?[:=]?\s*(?=[[{])/gi;

type BalancedJsonScan = { end: number; repaired: string } | null;

/** 从 `start`（必须是 `[` 或 `{`）起取一段括号配平的 JSON；扫到末尾未闭合时补齐。 */
const scanBalancedJson = (text: string, start: number): BalancedJsonScan => {
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[' || ch === '{') {
      stack.push(ch === '[' ? ']' : '}');
    } else if (ch === ']' || ch === '}') {
      if (stack.pop() !== ch) return null;
      if (stack.length === 0) return { end: i + 1, repaired: text.slice(start, i + 1) };
    }
  }
  // 截断：只补「不在字符串中间」的那种 —— 停在字符串里说明连值都没写完。
  if (inString || stack.length === 0) return null;
  return { end: text.length, repaired: text.slice(start) + stack.reverse().join('') };
};

const readBracketAskUserQuestions = (payload: unknown): Record<string, unknown>[] | null => {
  if (isRenderableQuestions(payload)) return payload;
  const record = asPlainRecord(payload);
  if (!record) return null;
  if (isRenderableQuestions(record.questions)) return record.questions;
  const args = readAskUserArgs(record);
  return args && isRenderableQuestions(args.questions) ? args.questions : null;
};

type BracketAskUserCall = { start: number; end: number; questions: Record<string, unknown>[] };

const findBracketAskUserCalls = (text: string): BracketAskUserCall[] => {
  if (!text || !/\[\s*(?:ask_user|askuserquestion)\b/i.test(text)) return [];
  const codeRegions = findAssistantCodeRegions(text);
  const isInsideCode = (index: number): boolean =>
    codeRegions.some(([start, end]) => index >= start && index < end);

  const calls: BracketAskUserCall[] = [];
  for (const match of text.matchAll(BRACKET_ASK_USER_HEAD_RE)) {
    const start = match.index ?? 0;
    if (isInsideCode(start)) continue;
    if (calls.length && start < calls[calls.length - 1].end) continue;
    const scan = scanBalancedJson(text, start + match[0].length);
    if (!scan) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(scan.repaired);
    } catch {
      continue;
    }
    const questions = readBracketAskUserQuestions(parsed);
    if (!questions) continue;
    // 吞掉方括号壳的闭合 `]`（有的话）。
    const tail = /^\s*\]/.exec(text.slice(scan.end));
    calls.push({ start, end: scan.end + (tail ? tail[0].length : 0), questions });
  }
  return calls;
};

/** 只剥能捞成卡片的那几段 —— 剥了却弹不出卡，用户就连问题都看不见了。 */
const stripBracketAskUserCalls = (text: string): string => {
  const calls = findBracketAskUserCalls(text);
  if (calls.length === 0) return text;
  let result = '';
  let cursor = 0;
  for (const call of calls) {
    result += text.slice(cursor, call.start);
    cursor = call.end;
  }
  result += text.slice(cursor);
  return result.trim();
};

export function extractAskUserCallFromAssistantText(
  text: string,
): Record<string, unknown>[] | null {
  const bracketCall = findBracketAskUserCalls(text)[0];
  if (bracketCall) return bracketCall.questions;
  if (!text || !TOOL_CALL_XML_QUICK_RE.test(text)) return null;
  const codeRegions = findAssistantCodeRegions(text);
  const isInsideCode = (index: number): boolean =>
    codeRegions.some(([start, end]) => index >= start && index < end);

  for (const match of text.matchAll(ASK_USER_CALL_BLOCK_RE)) {
    if (isInsideCode(match.index ?? 0)) continue;
    const call = parseAskUserCallJson(match[1] ?? '');
    if (!call) continue;
    if (!ASK_USER_TOOL_NAMES.has(readAskUserToolName(call))) continue;
    const args = readAskUserArgs(call);
    if (!args) continue;
    const questions = args.questions;
    if (!isRenderableQuestions(questions)) continue;
    return questions;
  }
  return null;
}
