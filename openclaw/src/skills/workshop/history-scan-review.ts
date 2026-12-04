import { randomUUID } from "node:crypto";
import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { CommandLane } from "../../process/lanes.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  buildSkillHistoryScanPrompt,
  type SkillHistoryScanPromptSession,
} from "./history-scan-prompt.js";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  extractShortboards,
  renderShortboardsSection,
  scoreSkillMarkdown,
  type RubricShortboard,
} from "./rubric-static-scorer.js";
import {
  HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
  resolveSkillHistoryScanReviewOutcome,
  assertSkillReviewRunSucceeded,
} from "./review-outcome.js";
import type {
  SkillWorkshopProposalMutationBudget,
  SkillWorkshopProposalReviewProgress,
} from "./types.js";

export const HISTORY_SCAN_SESSION_SEGMENT = "skill-workshop-history-scan";
const HISTORY_SCAN_TIMEOUT_MS = 10 * 60_000;
const log = createSubsystemLogger("skills/workshop");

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
  // 这里刻意不标 `SkillWorkshopProposalMutationBudget`：该类型里计数字段是可选，
  // 标注后下游 `failedMutations + 1` 之类会变成 `number | undefined`。保持结构推断，
  // 让本 run 的两个计数从一开始就是确定的 number。
  const proposalMutationBudget = {
    remaining: params.progress?.remaining ?? HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
    completed: params.progress?.proposalIds.length ?? 0,
    successfulMutations: params.progress?.successfulMutations ?? 0,
    failedMutations: 0,
    rejectedMutations: 0,
    mutatedProposalIds: new Set(params.progress?.proposalIds),
  } satisfies SkillWorkshopProposalMutationBudget;
  // 可写技能清单必须在**同一次 run 内**读一次，塞进提示词（2026-10-31 Bug 2）。
  // 之前审阅官看不到清单，只能凭对话里的字样猜技能名，猜出来的
  // 「nextwork-feature-inventory」「macos-window-capture」在用户机器上根本不存在。
  const { listWritableWorkspaceSkillSummaries } = await import("./workspace-skill-read.js");
  const writableSkillSummaries = listWritableWorkspaceSkillSummaries(params.workspaceDir, {
    config: params.config,
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const writableSkills = writableSkillSummaries.map((skill) =>
    skill.description ? { name: skill.name, description: skill.description } : { name: skill.name },
  );
  // 1119（评测闭环 §3 前置评分 + §4 软注入）：对可写技能跑 8 维静态评分，
  // 取每个技能得分最低的 3 个维度渲染软提示段。
  // 【2026-12-04 算法定案】固定 3 个、不设门槛（此前是「加权缺口 top-2 + 门槛」，已作废）。
  // 评分纯代码零 LLM；读取失败单技能跳过。没有任何可写技能（或评分全部降级）→ 空串 →
  // prompt 整段省略（行为与改动前一致）。
  const shortboardsSection = buildShortboardsForWritableSkills(writableSkillSummaries);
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
        writableSkills,
        shortboardsSection,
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
  // 2026-11-07：模型可自愈的校验拒绝单列一档（见 review-rejection.ts）。它不判死，
  // 但同样要在日志里留痕 —— 否则「扫描白跑」这类现场问题排查时看不见有过试错。
  if ((proposalMutationBudget.rejectedMutations ?? 0) > 0) {
    log.info(
      `history scan recovered from ${proposalMutationBudget.rejectedMutations} rejected proposal mutation(s), `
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

/**
 * 1119（评测闭环 §3/§4）：对可写技能跑前置 8 维评分，产出软提示段。
 * 单技能读取失败静默跳过；renderShortboardsSection 空串=无短板。
 */
function buildShortboardsForWritableSkills(
  skills: ReadonlyArray<{ name: string; filePath: string }>,
): string {
  const shortboards: RubricShortboard[] = [];
  for (const skill of skills) {
    let content: string | null = null;
    try {
      content = readFileSync(skill.filePath, "utf8");
    } catch {
      continue;
    }
    if (!content?.trim()) {
      continue;
    }
    const result = scoreSkillMarkdown(content, {
      skillDir: dirname(skill.filePath) || null,
    });
    const weakest = extractShortboards(result);
    if (weakest.length === 0) {
      continue;
    }
    shortboards.push({
      skillName: skill.name,
      total: result.total,
      weakest: weakest.map((entry) => ({
        dimension: entry.dimension,
        label: entry.label,
        guidance: entry.guidance,
      })),
    });
  }
  return renderShortboardsSection(shortboards);
}
