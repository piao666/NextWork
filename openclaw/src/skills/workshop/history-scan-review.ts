import { randomUUID } from "node:crypto";
import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { CommandLane } from "../../process/lanes.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import { readSkillUsageByKey } from "./curator.js";
import {
  buildSkillHistoryScanPrompt,
  type SkillHistoryScanPromptSession,
  type SkillHistoryScanSkillUsage,
} from "./history-scan-prompt.js";
import {
  HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
  resolveSkillHistoryScanReviewOutcome,
  assertSkillReviewRunSucceeded,
} from "./review-outcome.js";
import type { SkillWorkshopProposalReviewProgress } from "./types.js";

export const HISTORY_SCAN_SESSION_SEGMENT = "skill-workshop-history-scan";
const HISTORY_SCAN_TIMEOUT_MS = 10 * 60_000;
const log = createSubsystemLogger("skills/workshop");

/**
 * 审阅官的「调用次数 ≥3 才进化」清单。
 *
 * **必须带上 `params.env`**：测试与多实例都靠 `OPENCLAW_STATE_DIR` 指向各自的 state 库，
 * 用默认 env 会去读真实的 `%APPDATA%` 库（打破隔离）。
 *
 * **2026-10-30：必须带上同一个天数窗口。** 准入侧（`readSkillUsageSessionWindow`）只
 * 放行「窗口内达标技能」碰过的会话，这里若还报**累计**会话数，两边当场打架 ——
 * 清单写 `read in 12 sessions` 的技能，实际只进来 2 个会话，审阅官据此提的提案全是无据的。
 * 窗口和准入侧同一个来源（`historyScanIntervalDays`），0 = 不扫，此时也没人调到这里。
 *
 * 读不到就**退化成不限**（返回 undefined ⇒ prompt 里不出现门槛段）：本地 state 库
 * 偶发读失败不该把整个进化链路打成零产出，留一条 warning 可查即可。
 */
function readHistoryScanSkillUsage(
  env: NodeJS.ProcessEnv | undefined,
  config: OpenClawConfig,
): ReadonlyMap<string, SkillHistoryScanSkillUsage> | undefined {
  const intervalDays = resolveSkillWorkshopConfig(config).autonomous.historyScanIntervalDays;
  try {
    return readSkillUsageByKey(
      env ? { env } : {},
      intervalDays >= 1
        ? { sinceMs: Date.now() - intervalDays * 24 * 60 * 60_000 }
        : {},
    );
  } catch (error) {
    log.warn(
      `history scan skill usage unavailable, skipping the call threshold: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

export async function runSkillHistoryScanReview(params: {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  modelRef?: { model: string; provider: string };
  onComplete?: (ideasFound: number) => Promise<void>;
  onProgress?: (progress: SkillWorkshopProposalReviewProgress) => Promise<void>;
  progress?: SkillWorkshopProposalReviewProgress;
  runId?: string;
  sessions: readonly SkillHistoryScanPromptSession[];
  workspaceDir: string;
}): Promise<number> {
  if (params.sessions.length === 0) {
    return 0;
  }
  const modelRef =
    params.modelRef ?? resolveDefaultModelForAgent({ cfg: params.config, agentId: params.agentId });
  const proposalMutationBudget = {
    remaining: params.progress?.remaining ?? HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
    completed: params.progress?.proposalIds.length ?? 0,
    successfulMutations: params.progress?.successfulMutations ?? 0,
    failedMutations: 0,
    mutatedProposalIds: new Set(params.progress?.proposalIds),
  };
  const proposalReviewCompletion = params.onComplete
    ? {
        completed: false,
        complete: async () => {
          const ideasFound = resolveSkillHistoryScanReviewOutcome({
            ideasFound: proposalMutationBudget.completed,
            proposalMutationBudgetRemaining: proposalMutationBudget.remaining,
            successfulMutations: proposalMutationBudget.successfulMutations,
            failedMutations: proposalMutationBudget.failedMutations,
          });
          await params.onComplete?.(ideasFound);
        },
        recordProgress: params.onProgress,
      }
    : undefined;
  const runId = params.runId ?? `${HISTORY_SCAN_SESSION_SEGMENT}:${randomUUID()}`;
  const preparedRunAdmission = prepareSystemAgentRunAdmission(
    params.config,
    runId,
    params.agentId,
    "skill-workshop.history-scan",
  );
  let runError: unknown;
  try {
    const sessionId = randomUUID();
    const sessionKey = `agent:${params.agentId}:${HISTORY_SCAN_SESSION_SEGMENT}:incognito-${sessionId}`;
    const { runEmbeddedAgent } = await import("../../agents/embedded-agent.js");
    const result = await runEmbeddedAgent({
      preparedRunAdmission,
      sessionId,
      sessionKey,
      sandboxSessionKey: sessionKey,
      sessionManager: SessionManager.inMemory(params.workspaceDir),
      agentId: params.agentId,
      trigger: "manual",
      lane: CommandLane.SkillWorkshopReview,
      agentHarnessId: "openclaw",
      agentHarnessRuntimeOverride: "openclaw",
      workspaceDir: params.workspaceDir,
      config: params.config,
      prompt: buildSkillHistoryScanPrompt({
        sessions: params.sessions,
        requireCompletion: proposalReviewCompletion !== undefined,
        skillUsage: readHistoryScanSkillUsage(params.env, params.config),
      }),
      provider: modelRef.provider,
      model: modelRef.model,
      // A smaller configured fallback must not receive a prompt sized for the primary model.
      modelSelectionLocked: true,
      modelFallbacksOverride: [],
      timeoutMs: HISTORY_SCAN_TIMEOUT_MS,
      runId,
      toolsAllow: ["skill_workshop"],
      disableTrajectory: true,
      skillWorkshopProposalOnly: true,
      // 2026-10-30 现场：这里原来**没传**这个开关，`resolveProposalOnlyActions` 于
      // updateProposals=false 时把 `update` / `patch` / `prepare_patch` 整条剥掉，只剩
      // create/revise/list/inspect/complete。审阅官遇到「已装技能 + 零 pending 提案」
      // 这个**最常见**的组合就彻底无路可走：revise 报 "No pending skill proposal
      // matched"，create 报 "Skill already exists"，于是三次 mutation 预算全烧在
      // 试错上，一枪空转 136 秒、零提案。必须在提案模式下放开改已装技能。
      skillWorkshopUpdateProposals: true,
      // 2026-10-30 需求方口径：历史扫描**只做更新，不做新建**。提示词里已删掉
      // 「没有现成技能就 action=create」那条路，但光靠提示词不够 ——
      // `resolveProposalOnlyActions` 默认无条件把 create 放进白名单，模型一旦自己去猜
      // 就会被放行。这个开关只作用于本条 run，经验沉淀/集合校对/前台自调都保持原样；
      // 库里存量的 `kind="create"` 提案走 apply/reject，与此无关，照旧能采纳/不采纳。
      skillWorkshopDenyCreate: true,
      skillWorkshopProposalEnv: params.env,
      skillWorkshopProposalMutationBudget: proposalMutationBudget,
      skillWorkshopProposalReviewCompletion: proposalReviewCompletion,
      skillWorkshopOrigin: { agentId: params.agentId, runId },
      cleanupBundleMcpOnRunEnd: true,
      bootstrapContextMode: "lightweight",
      skillsSnapshot: { prompt: "", skills: [] },
      verboseLevel: "off",
      reasoningLevel: "off",
      suppressToolErrorWarnings: true,
    });
    assertSkillReviewRunSucceeded(result);
  } catch (error) {
    runError = error;
  } finally {
    preparedRunAdmission.close();
  }
  // 2026-10-27：failedMutations 不再单独判死整批（见 review-outcome.ts 的注释），
  // 但也不能静默吞掉 —— 这里留一条 warn，排查时能看见「哪些 run 有变更没落盘」。
  if (proposalMutationBudget.failedMutations > 0) {
    log.warn(
      `history scan finished with ${proposalMutationBudget.failedMutations} failed proposal mutation(s), `
        + `${proposalMutationBudget.successfulMutations} succeeded`,
    );
  }
  if (proposalReviewCompletion?.completed) {
    return proposalMutationBudget.completed;
  }
  return resolveSkillHistoryScanReviewOutcome({
    ideasFound: proposalMutationBudget.completed,
    proposalMutationBudgetRemaining: proposalMutationBudget.remaining,
    successfulMutations: proposalMutationBudget.successfulMutations,
    failedMutations: proposalMutationBudget.failedMutations,
    ...(runError === undefined ? {} : { runError }),
  });
}
