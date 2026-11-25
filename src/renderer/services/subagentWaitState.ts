import { SubagentToolName, SubagentYield } from '../../shared/cowork/subagent';
import type { CoworkMessage, SubagentSessionSummary } from '../types/cowork';

export const SubagentWaitPhase = {
  Children: 'children',
  Summary: 'summary',
} as const;
export type SubagentWaitPhase = typeof SubagentWaitPhase[keyof typeof SubagentWaitPhase];

/**
 * 从本轮消息流推导「主会话正卡在等子代理」的状态：本轮 spawn 过子代理、
 * 最近一次 yield 成功、且 spawn 出的子代理还有活着的 → Children（等它们
 * 跑完）；子代理都完成了 → Summary（等模型汇总）。其余情形返回 null。
 * 只认本轮（user 消息重置状态），不拿上一轮的旧 handoff 误报。
 * 抄自上游 LobsterAI getSubagentWaitPhase。
 */
export function getSubagentWaitPhase(
  messages: readonly CoworkMessage[],
  subagents: readonly SubagentSessionSummary[],
): SubagentWaitPhase | null {
  const spawnIds = new Set<string>();
  const yieldIds = new Set<string>();
  let waiting = false;
  for (const message of messages) {
    if (message.type === 'user') {
      spawnIds.clear();
      yieldIds.clear();
      waiting = false;
    } else if (message.type === 'assistant' && message.content.trim()) {
      waiting = false;
    } else if (message.type === 'tool_use') {
      waiting = false;
      const id = message.metadata?.toolUseId;
      if (typeof id !== 'string') continue;
      if (message.metadata?.toolName === SubagentToolName.Spawn) spawnIds.add(id);
      if (message.metadata?.toolName === SubagentToolName.Yield) yieldIds.add(id);
    } else if (message.type === 'tool_result' && yieldIds.has(String(message.metadata?.toolUseId))) {
      try {
        const result = JSON.parse(message.content);
        waiting = result?.status === SubagentYield.ResultStatus && !result.error && !message.metadata?.isError;
      } catch { waiting = false; }
    }
  }
  // 2026-11-13 放宽：不再要求 child.sessionKey——spawn 占位行（tracker
  // onToolStart 即入库）没有 sessionKey，等 result 补 key 的窗口期内照样要
  // 显示「等待子 Agent」。error 的 spawn 失败行不算在等，等汇总/直接回复都
  // 轮不到它。
  const children = subagents.filter(child => spawnIds.has(child.id) && child.status !== 'error');
  if (!waiting || children.length === 0) return null;
  return children.some(child => child.status === 'running')
    ? SubagentWaitPhase.Children
    : SubagentWaitPhase.Summary;
}
