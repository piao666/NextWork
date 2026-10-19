export const isSubagentSessionKey = (sessionKey: string): boolean => sessionKey.includes(':subagent:');

/**
 * 从引擎的 sessionKey 解析出子会话所属的 agentId。
 *
 * 正则**不能写死 `:subagent:`**（2026-10-19 客户报障修正）：引擎的 sessionKey 形如
 * `agent:<agentId>:<namespace>:<id>`，`subagent` 只是 namespace 之一。客户端 1.0.3
 * 时期引擎派发的子会话用的是 `dashboard` namespace（例
 * `agent:main:dashboard:fcdfa9a8-d800-443b-9535-1bf2f2b8660a`），旧正则解析不出 agentId
 * 而返回 null，`SubagentSessionMaterializer.shouldMaterialize` 随即走
 * `if (!childAgentId) return true` 的 fail-open 分支，把本属于主 agent 自己的子会话物化成了
 * 平级 cowork_sessions 行 → 与主会话并列出现在左侧会话列表（客户报障现象）。
 *
 * 故只锚定 `agent:<agentId>:`，namespace 不参与判断 —— agentId 恒为第二段。
 */
export const parseAgentIdFromSubagentSessionKey = (sessionKey: string): string | null => {
  const match = sessionKey.match(/^agent:([^:]+):/);
  return match?.[1]?.trim() || null;
};
