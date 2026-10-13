/** Lazy preparation runtimes and session lifecycle helpers for cron runs. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { retireSessionMcpRuntime } from "../../agents/agent-bundle-mcp-tools.js";
import { hasAnyAuthProfileStoreSource } from "../../agents/auth-profiles/source-check.js";
import { SILENT_REPLY_TOKEN } from "../../auto-reply/tokens.js";
import type { CliDeps } from "../../cli/outbound-send-deps.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
import type {
  CronAgentExecutionPhaseUpdate,
  CronAgentExecutionStarted,
  CronJob,
  CronStoredJob,
} from "../types.js";
import type { MutableCronSession } from "./run-session-state.js";
import { logWarn } from "./run.runtime.js";
import type { RunCronAgentTurnResult } from "./run.types.js";

export type RunCronAgentTurnParams = {
  cfg: OpenClawConfig;
  deps: CliDeps;
  job: CronStoredJob;
  message: string;
  abortSignal?: AbortSignal;
  signal?: AbortSignal;
  onExecutionStarted?: (info?: CronAgentExecutionStarted) => void;
  onExecutionPhase?: (info: CronAgentExecutionPhaseUpdate) => void;
  onLaneWait?: (info?: { waiting?: boolean }) => void;
  sessionKey: string;
  agentId?: string;
  lane?: string;
};

export function resolveCronAgentTurnMessage(input: RunCronAgentTurnParams): string {
  if (input.job.payload.kind === "agentTurn") {
    return input.job.payload.message;
  }
  return input.message;
}

export type WithRunSession = (
  result: Omit<RunCronAgentTurnResult, "sessionId" | "sessionKey">,
) => RunCronAgentTurnResult;

const sessionAccessorRuntimeLoader = createLazyImportLoader(
  () => import("../../config/sessions/session-accessor.js"),
);
const cronExternalContentRuntimeLoader = createLazyImportLoader(
  () => import("./run-external-content.runtime.js"),
);
const cronAuthProfileRuntimeLoader = createLazyImportLoader(
  () => import("./run-auth-profile.runtime.js"),
);
const cronRecentHistoryRuntimeLoader = createLazyImportLoader(
  () => import("./run-recent-history.runtime.js"),
);
export async function loadSessionAccessorRuntime() {
  return await sessionAccessorRuntimeLoader.load();
}

export async function loadCronExternalContentRuntime() {
  return await cronExternalContentRuntimeLoader.load();
}

export async function loadCronRecentHistoryRuntime() {
  return await cronRecentHistoryRuntimeLoader.load();
}

async function loadCronAuthProfileRuntime() {
  return await cronAuthProfileRuntimeLoader.load();
}

function hasConfiguredAuthProfiles(cfg: OpenClawConfig): boolean {
  return (
    Boolean(cfg.auth?.profiles && Object.keys(cfg.auth.profiles).length > 0) ||
    Boolean(cfg.auth?.order && Object.keys(cfg.auth.order).length > 0)
  );
}

/**
 * Resolves the run's auth profile, skipping the lazy runtime entirely when no
 * override, configured profile, or store source exists for it to find. Auth
 * resolution may mutate session state, so it uses the store and key that
 * persistence will write.
 */
export async function resolveCronAuthSelection(params: {
  cfg: OpenClawConfig;
  provider: string;
  modelId: string;
  configuredProfileId?: string;
  harnessRuntime: Parameters<
    CronAuthProfileRuntime["resolveSessionAuthSelection"]
  >[0]["harnessRuntime"];
  agentDir: string;
  cronSession: MutableCronSession;
  sessionKey: string;
  isNewSession: boolean;
}) {
  const hasSessionOverride = Boolean(params.cronSession.sessionEntry.authProfileOverride?.trim());
  if (
    !hasSessionOverride &&
    !hasConfiguredAuthProfiles(params.cfg) &&
    !hasAnyAuthProfileStoreSource(params.agentDir)
  ) {
    return undefined;
  }
  const runtime = await loadCronAuthProfileRuntime();
  return await runtime.resolveSessionAuthSelection({
    cfg: params.cfg,
    provider: params.provider,
    modelId: params.modelId,
    ...(params.configuredProfileId ? { configuredProfileId: params.configuredProfileId } : {}),
    harnessRuntime: params.harnessRuntime,
    agentDir: params.agentDir,
    sessionEntry: params.cronSession.sessionEntry,
    sessionStore: params.cronSession.store,
    sessionKey: params.sessionKey,
    storePath: params.cronSession.storePath,
    isNewSession: params.isNewSession,
  });
}

type CronAuthProfileRuntime = Awaited<ReturnType<typeof loadCronAuthProfileRuntime>>;

export async function retireRolledCronSessionMcpRuntime(params: {
  job: CronJob;
  cronSession: MutableCronSession;
}) {
  if (params.job.sessionTarget === "isolated") {
    return;
  }
  const previousSessionId = normalizeOptionalString(params.cronSession.previousSessionId);
  const currentSessionId = normalizeOptionalString(params.cronSession.sessionEntry.sessionId);
  if (!previousSessionId || previousSessionId === currentSessionId) {
    return;
  }
  await retireSessionMcpRuntime({
    sessionId: previousSessionId,
    reason: "cron-session-rollover",
    onError: (error, sessionId) => {
      logWarn(
        `[cron:${params.job.id}] Failed to dispose retired bundle MCP runtime for session ${sessionId}: ${String(error)}`,
      );
    },
  });
}

export function appendCronUnattendedRunPreamble(
  commandBody: string,
  opts: { externalHook: boolean; deliverySuppressed?: boolean },
) {
  const core = `这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 ${SILENT_REPLY_TOKEN}。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。`;
  // 「最终回复就是交付物」这句话本身没有堵住两个出口，2026-10-13 客户机实证：
  //   · 模型把它兑现成**文件** —— 任务正文只写了「每日发送2段简短的英语对话给
  //     我，旅行，日常口语相关的」，模型却 `write` 出 每日英语对话_2026-10-13.md
  //     落到会话 cwd（16:53:24，原始动作见客户机 messages.jsonl）；
  //   · 末句「如果这个任务已经不再需要，请在你的工具允许的情况下删除它」把
  //     automations 工具主动摆到模型面前，而对**创建**只字未提 —— 同一轮里模型
  //     `automations` 先 list 再 create，凭空多出一个 job（374fc60d）。
  // 与下面 suppressed 段同型（那次是模型为兑现这句话自行调用外发工具），所以同样
  // 在这里补约束，而不是去改任务定义或加工具闸门 —— 任务正文明确写了要写文件的
  // 场景必须照旧放行，闸门挡不住「没写却做了」。
  const trustedExtra =
    " 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件；也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。";
  // 「不投递」的含义必须传达到模型：调度器不会把结果送到任何消息渠道，模型也
  // 不得自己找路外发。少了这段，模型为了兑现「最终回复就是交付物」会自行调用
  // conversations_send / message 把内容直接发到 IM（2026-09-26：用户选了「不投递」
  // 的每日古诗任务，钉钉仍然收到机器人卡片，就是这个缺口）。
  const suppressed = opts.deliverySuppressed
    ? "\n\n本次运行不对外投递：调度器不会把你的输出送到任何消息渠道，你也不要主动向任何会话或渠道发送消息（不要调用 message、conversations、sessions_send 这类外发工具）。把结果写进最终回复即可。"
    : "";
  return `${commandBody}\n\n${core}${opts.externalHook ? "" : trustedExtra}${suppressed}`;
}
