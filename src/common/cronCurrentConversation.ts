/**
 * 定时任务「最近对话摘要块」的展示侧剥离。
 *
 * 引擎对 `sessionTarget: "current"` 的任务，会在 prompt **最前面**拼一段近期对话
 * 摘录（openclaw/src/cron/isolated-agent/run-current-context.ts 的
 * buildCurrentConversationContextBlock，注入点 run-prepare.ts）。拼装顺序是：
 *
 *   [cron:<id> <name>] Recent conversation:
 *   - Assistant: <某轮回复前 220 字>
 *   - User: <某轮输入前 220 字>
 *   ...
 *
 *   <任务正文>
 *
 * 用途是让「在当前会话里跑」的定时任务知道上文说了什么。所以这段同样是
 * **给模型看的输入**：既不是用户输入，也不是本轮的产出。块头和每条的角色前缀
 * 都是硬编码英文，展示侧一直没剥 —— 外层 `[cron:…]` 前缀一剥，英文块头就直接
 * 裸露在气泡顶上（2026-11-07 用户对着「每日成语分享」截图反馈）。
 *
 * 匹配口径与 cronRecentRunHistory.ts / cronUnattendedPreamble.ts 一致：宁可不剥，
 * 不许误删。这里靠**结构**而不是文案来锚定：
 *
 *   1. 块头必须**独占文首一行** —— 引擎拼的是
 *      `[cron:...] ${context}\n\n${originalMessage}`，剥掉路由前缀后块头一定在
 *      文首。用户在自己的任务正文中段写一句 "Recent conversation:" 不会命中。
 *   2. 块头之后必须紧跟**至少一行** `- User: ` / `- Assistant: ` 形态的行。
 *      两条合起来要求「文首英文块头 + 紧随其后的英文角色行」，中文正文里几乎
 *      不可能同时满足；真满足了，那也确实只可能是引擎这一块。
 *
 * 块尾不设文案锚：引擎的行格式是固定的，遇到第一条不符合 `- User:` /
 * `- Assistant:` 前缀的行（空行或任务正文）就收口。哪天真改了行格式，这里整条
 * 失配、退回原样显示 —— 与另两个剥离函数同样刻意选的失败方向。
 *
 * 处置口径同前言：历史落库的旧文案由展示侧规则处理，不去重写历史数据。
 */

/** 快速守卫与正则共用同一段文案，避免两处漂移。 */
const EN_ANCHOR = 'Recent conversation:';

/**
 * 单行形态：`- User: ` 或 `- Assistant: ` 开头。
 * 引擎生成每条时已把换行压平（chat-content.ts 的 normalizeText 把 `\s+` 换成
 * 空格），所以这里按行匹配是安全的，一条摘录不会被拆成多行。
 */
const EN_LINE_RE_SRC = '[ \\t]*- (?:User|Assistant):';

const EN_BLOCK_RE = new RegExp(
  // 文首（允许前导空白）+ 块头独占一行 + 至少一行角色行 + 其后的一条空行
  '^[ \\t]*' + EN_ANCHOR + '[ \\t]*(?:\\r?\\n)' + '(?:' + EN_LINE_RE_SRC + '[^\\n]*(?:\\r?\\n|$))+'
    // 引擎拼的是 `${context}\n\n${originalMessage}`：块与正文之间那一个空行属于
    // 分隔符，块没了就不该留一行空白在气泡顶上，一并吃掉。
    + '(?:[ \\t]*\\r?\\n)?',
);

/**
 * 把引擎拼在 prompt 最前面的最近对话摘要块整段删掉，只留任务本身的内容。
 * 幂等，且不会碰不含该块的消息。
 */
export function stripCronCurrentConversationBlock(text: string): string {
  if (!text || !text.includes(EN_ANCHOR)) return text;
  return text.replace(EN_BLOCK_RE, '');
}
