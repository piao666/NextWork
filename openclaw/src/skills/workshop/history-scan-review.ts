import { randomUUID } from "node:crypto";
import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { CommandLane } from "../../process/lanes.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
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
 * 读不到就**退化成不限**（返回 undefined ⇒ prompt 里不出现门槛段）：本地 state 库
 * 偶发读失败不该把整个进化链路打成零产出，留一条 warning 可查即可。
 */
function readHistoryScanSkillUsage(
  env: NodeJS.ProcessEnv | undefined,
): ReadonlyMap<string, SkillHistoryScanSkillUsage> | undefined {
  try {
    return readSkillUsageByKey(env ? { env } : {});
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
        skillUsage: readHistoryScanSkillUsage(params.env),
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
