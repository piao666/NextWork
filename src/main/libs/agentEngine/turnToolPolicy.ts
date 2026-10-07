export const OpenClawPlanModeToolName = {
  AskUser: 'ask_user',
  CreateGoal: 'create_goal',
  Exec: 'exec',
  GetGoal: 'get_goal',
  Process: 'process',
  Read: 'read',
  UpdateGoal: 'update_goal',
  WebSearch: 'web_search',
} as const;

export const OPENCLAW_TOOL_SEARCH_MODE = 'directory' as const;

export type TurnToolSurfaceDiagnostic = {
  toolSearchMode: typeof OPENCLAW_TOOL_SEARCH_MODE;
  toolsAllowMode: 'runtime-inventory' | 'plan-mode-read-only';
  restrictionReason: 'none' | 'unapproved-plan-mode';
  skillCatalogEntryCount: number | null;
  skillFilterIds: string[];
};

export function buildTurnToolSurfaceDiagnostic(input: {
  planMode?: boolean;
  planModeExecutionApproved?: boolean;
  skillCatalogEntryCount?: number | null;
  skillFilterIds?: readonly string[];
}): TurnToolSurfaceDiagnostic {
  const restricted = input.planMode === true && input.planModeExecutionApproved !== true;
  return {
    toolSearchMode: OPENCLAW_TOOL_SEARCH_MODE,
    toolsAllowMode: restricted ? 'plan-mode-read-only' : 'runtime-inventory',
    restrictionReason: restricted ? 'unapproved-plan-mode' : 'none',
    skillCatalogEntryCount: input.skillCatalogEntryCount ?? null,
    skillFilterIds: [...(input.skillFilterIds ?? [])],
  };
}

const PLAN_MODE_TOOLS = [
  OpenClawPlanModeToolName.AskUser,
  OpenClawPlanModeToolName.WebSearch,
  OpenClawPlanModeToolName.Read,
  OpenClawPlanModeToolName.Exec,
  OpenClawPlanModeToolName.Process,
  OpenClawPlanModeToolName.GetGoal,
  OpenClawPlanModeToolName.CreateGoal,
  OpenClawPlanModeToolName.UpdateGoal,
] as const;

type TurnToolPolicyInput = {
  planMode?: boolean;
  planModeExecutionApproved?: boolean;
};

/**
 * The vendored OpenClaw v2026.8.1 gateway validates chat.send params with a
 * closed schema and rejects an unknown `toolsAllow` property with
 * INVALID_REQUEST. Keep the safety allowlist available for unapproved Plan
 * Mode, but only forward it when an engine build explicitly supports it.
 */
export function isChatSendToolsAllowForwardingEnabled(): boolean {
  return process.env.OPENCLAW_CHAT_SEND_TOOLS_ALLOW === '1';
}

/**
 * Ordinary turns use OpenClaw's effective tool inventory and native Tool
 * Search catalog. A prompt classifier must never remove tools before the
 * model can discover them. The only per-turn allowlist is the explicit,
 * unapproved Plan Mode safety boundary; normal OpenClaw policy, sandboxing,
 * and approvals still govern every tool execution.
 *
 * 2026-10-04 的例外在**另一个字段**上，不是这里的 `toolsAllow`：插件的 per-turn
 * 过滤走 `pluginFilter`（chat.send 的独立字段，只覆盖插件自有工具），且只在分类器
 * **点名**（非空结果）时由 app 侧下发 —— 空结果不下发，工具面原样。纪律本身没动：
 * 没有任何东西「主动」摘工具，只有分类器给出了明确指向时才收窄那一个维度。
 */
export function resolveTurnToolsAllow(input: TurnToolPolicyInput): string[] | undefined {
  if (input.planMode && !input.planModeExecutionApproved) {
    return [...PLAN_MODE_TOOLS];
  }
  return undefined;
}
