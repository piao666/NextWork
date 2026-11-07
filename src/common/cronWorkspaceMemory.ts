/**
 * 定时任务「工作区每日记录注入块」的展示侧剥离。
 *
 * 引擎在 isolated 定时任务轮次里，除了历轮产出回灌块，还会再拼一段工作区
 * memory 正文（openclaw/src/cron/isolated-agent/run-workspace-memory.runtime.ts
 * 的 buildWorkspaceMemoryBlock）。整条 prompt 的形状是:
 *
 *   路由前缀 + 任务指令 + 时间块 + 历轮回灌块 + 每日记录块 + 无人值守前言
 *
 * 为什么要注入它：isolated 轮每轮全新会话，引擎的 startup memory 回灌只挂在
 * 「主会话 bare reset」链上，cron 轮从来读不到 agent workspace 的 memory 目录。
 * 于是「每周出周报」这类任务只能自己去 exec 翻目录，翻错 home 就得出「系统里
 * 没有数据」的结论 —— 2026-11-06 周报事故就是这条链。
 *
 * 但这段同样是**给模型看的输入**：它里面是用户的日记原文，绝不能出现在聊天气泡
 * 里 —— 那既是隐私事故，也会让用户以为自己发过这些东西。展示侧必须剥掉。
 *
 * 匹配口径与 cronRecentRunHistory.ts / cronUnattendedPreamble.ts 一致：锚固定
 * 中文长句，块头必须独占行首，不用宽松关键词，用户自己写的任务内容不会命中。
 *
 * 块尾用两个锚取先到者：FOOTER 末句（正常形态）优先，文末兜底。兜底不是凑数 ——
 * 引擎哪天改了 FOOTER 文案，有它就是「多剥一点」，没有它就是「整块留着」；注入块
 * 永远在无人值守前言之前，所以调用方必须先剥掉前言，这里切到文末就是切到它自己
 * 的尾巴。块头被改写时整条失配、退回原样显示，不会误删用户内容 —— 与既有两处
 * 一样，这是刻意选的失败方向。
 *
 * 调用顺序也是硬约束：本块排在历轮回灌块**之后**，所以必须先剥本块再剥回灌块。
 * 反过来的话，回灌块的尾锚会先命中、本块整段裸露（回灌块的文末兜底依赖「它是
 * 最后一节」这个前提）。
 */

/** 快速守卫与正则共用同一段文案，避免两处漂移。 */
const ZH_ANCHOR = '以下内容由运行时从本工作区的每日记录（memory 目录）读取';

/** FOOTER 末句：块尾的精确锚（引擎 buildWorkspaceMemoryBlock 的 WORKSPACE_MEMORY_FOOTER）。 */
const ZH_FOOTER_TAIL = '如果这里缺少你需要的时间段，如实说明缺少哪几天即可，不要编造。';

const ZH_BLOCK_RE = new RegExp(
  // 行首（或文首）+ 块头 → 非贪婪跨越 → 末句 或 文末
  '(?:^|\\n+)[ \\t]*' + ZH_ANCHOR + '[\\s\\S]*?(?:' + ZH_FOOTER_TAIL + '|(?![\\s\\S]))',
  'g',
);

/**
 * 把用户消息里引擎拼进去的每日记录块整段删掉，只留任务本身的内容。
 * 幂等，且不会碰不含该文案的消息。
 */
export function stripCronWorkspaceMemoryBlock(text: string): string {
  if (!text || !text.includes(ZH_ANCHOR)) return text;
  return text.replace(ZH_BLOCK_RE, '');
}
