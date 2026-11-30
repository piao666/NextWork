/**
 * 子代理工具名与 yield 结果的常量约定。抄自上游 LobsterAI
 * src/shared/cowork/subagent.ts（commit 7f1699ca）——只取等待态推导
 * 需要的两块，其余（yield 的完整状态机）暂不搬。
 */
export const SubagentToolName = {
  Spawn: 'sessions_spawn',
  Yield: 'sessions_yield',
} as const;

export const SubagentYield = {
  ToolName: SubagentToolName.Yield,
  /** yield 成功时 result JSON 里的 status 字段值。 */
  ResultStatus: 'yielded',
} as const;
