/**
 * 2026-11-17 技能自进化 S3（算法 §4.1–4.5）：定向回溯 run。
 *
 * 这条 run 的触发链：
 * ```
 * cron tick → isSkillEvolutionTriggered(某技能) → runSkillDirectedReview(该技能)
 * ```
 *
 * 与历史扫描的分工（这是设计要点）：
 * - 历史扫描：不知道哪个技能值得改，扫一批会话自己找；候选宽、口径保守；
 * - 定向回溯：**已确认某技能被真实应用 ≥3 次**，只取该技能的 confirmed 会话做
 *   跨实例模式归纳，产出该技能自己的 SKILL.md 修订提案。
 *
 * 落在同一个提案仓储上（`skill_workshop` 工具链），所以 pending → revise 去重、
 * 审批、回退等机制全部复用，不需要新造一套。
 */
import { randomUUID } from "node:crypto";
import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { CommandLane } from "../../process/lanes.js";
import { listSkillConfirmedSessions, type SkillConfirmedSession } from "./curator.js";
import {
  buildSkillDirectedReviewPrompt,
  type SkillDirectedSample,
} from "./directed-review-prompt.js";
import { formatSkillHistoryScanTranscript } from "./history-scan-transcript-content.js";
// 同文件还按 skillKey 复用读路径的提案查询（见 runSkillDirectedReview 内），
// 这里静态导入（模块已在 service.ts 静态图内，动态导入只是 rolldown 的
// INEFFECTIVE_DYNAMIC_IMPORT 警告源，并不能真正懒加载）。
import { listSkillProposals } from "./service-query.js";
import {
  HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
  assertSkillReviewRunSucceeded,
} from "./review-outcome.js";
import type { SkillWorkshopProposalMutationBudget } from "./types.js";

const DIRECTED_REVIEW_TIMEOUT_MS = 10 * 60_000;
const DIRECTED_REVIEW_SESSION_SEGMENT = "skill-workshop-directed";
/** 算法 §4.3：样本量 K = 最近 10~15 个命中，取上限 15。 */
const DIRECTED_REVIEW_MAX_SAMPLES = 15;
/** 单样本 transcript 上限（与历史扫描同量级，避免单条撑爆 prompt）。 */
const DIRECTED_REVIEW_MAX_TRANSCRIPT_CHARS = 16_000;

const log = createSubsystemLogger("skills/workshop");

export type DirectedReviewOutcome =
  | { status: "skipped"; reason: string }
  | { status: "ok"; proposals: number }
  | { status: "error"; error: string };

/**
 * 对单个技能跑一次定向回溯。
 *
 * 失败语义：任何一步失败都返回 `{status:"error"}` 而不是抛 —— 调用方（cron tick）
 * 要继续处理同一批的其他技能，一条炸掉不能拖垮整轮。
 */
export async function runSkillDirectedReview(params: {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  skillFile: string;
  workspaceDir: string;
  abortSignal?: AbortSignal;
}): Promise<DirectedReviewOutcome> {
  params.abortSignal?.throwIfAborted();
  const workspaceDir = params.workspaceDir;
  const { readWorkspaceSkillFile } = await import("../lifecycle/workspace-skill-write.js");
  let skillContent: string | null = null;
  try {
    skillContent = await readWorkspaceSkillFile(params.skillFile);
  } catch (error) {
    return { status: "error", error: `cannot read target skill: ${String(error)}` };
  }
  if (!skillContent?.trim()) {
    return { status: "skipped", reason: "target skill body is empty or missing" };
  }

  const confirmed = listSkillConfirmedSessions(
    { skillFile: params.skillFile, limit: DIRECTED_REVIEW_MAX_SAMPLES },
    params.env ? { env: params.env } : {},
  );
  if (confirmed.length === 0) {
    return { status: "skipped", reason: "no confirmed sessions" };
  }

  // 汇总样本：每条命中会话各自读 transcript（含 thinking 链，C5 已把它渲染成可读文本）。
  const samples = await collectDirectedSamples({
    agentId: params.agentId,
    config: params.config,
    env: params.env,
    confirmed,
  });
  if (samples.length === 0) {
    return { status: "skipped", reason: "no readable transcripts" };
  }

  const pendingProposalName = await findPendingProposalName({
    agentId: params.agentId,
    workspaceDir,
    skillKey: skillKeyOf(skillContent),
    env: params.env,
  });

  const prompt = buildSkillDirectedReviewPrompt({
    skillKey: skillKeyOf(skillContent),
    skillContent,
    samples,
    ...(pendingProposalName ? { pendingProposalName } : {}),
  });

  const modelRef = resolveDefaultModelForAgent({ cfg: params.config, agentId: params.agentId });
  const runId = `${DIRECTED_REVIEW_SESSION_SEGMENT}:${randomUUID()}`;
  const preparedRunAdmission = prepareSystemAgentRunAdmission(
    params.config,
    runId,
    params.agentId,
    "skill-workshop.directed-review",
  );
  const proposalMutationBudget: SkillWorkshopProposalMutationBudget = {
    remaining: HISTORY_SCAN_MAX_PROPOSAL_MUTATIONS,
    completed: 0,
    successfulMutations: 0,
    failedMutations: 0,
    rejectedMutations: 0,
    mutatedProposalIds: new Set<string>(),
  };
  try {
    const sessionId = randomUUID();
    const sessionKey = `agent:${params.agentId}:${DIRECTED_REVIEW_SESSION_SEGMENT}:incognito-${sessionId}`;
    const { runEmbeddedAgent } = await import("../../agents/embedded-agent.js");
    const result = await runEmbeddedAgent({
      preparedRunAdmission,
      sessionId,
      sessionKey,
      sandboxSessionKey: sessionKey,
      sessionManager: SessionManager.inMemory(workspaceDir),
      // detached：这条 run 自己不产生 transcript，也不会再触发 agent_end 副作用
      // （`attempt-finalize.ts` 对 detached 跳过）—— 防「回溯 run 又触发判定」的递归。
      sessionPersistence: "detached",
      agentId: params.agentId,
      trigger: "manual",
      lane: CommandLane.SkillWorkshopReview,
      agentHarnessId: "openclaw",
      agentHarnessRuntimeOverride: "openclaw",
      workspaceDir,
      config: params.config,
      prompt,
      provider: modelRef.provider,
      model: modelRef.model,
      modelSelectionLocked: true,
      modelFallbacksOverride: [],
      timeoutMs: DIRECTED_REVIEW_TIMEOUT_MS,
      runId,
      toolsAllow: ["skill_workshop"],
      disableTrajectory: true,
      skillWorkshopProposalOnly: true,
      // 定向回溯只改已装技能，绝不新建（与历史扫描同口径）。
      skillWorkshopUpdateProposals: true,
      skillWorkshopDenyCreate: true,
      skillWorkshopProposalEnv: params.env,
      skillWorkshopProposalMutationBudget: proposalMutationBudget,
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
    log.warn(`directed review failed for ${params.skillFile}: ${String(error)}`);
    return { status: "error", error: String(error) };
  } finally {
    preparedRunAdmission.close();
  }
  return { status: "ok", proposals: proposalMutationBudget.completed ?? 0 };
}

/** 从 SKILL.md 里取技能 key（frontmatter name）；取不到时退回目录名。 */
function skillKeyOf(skillContent: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillContent);
  const nameMatch = match ? /^name:\s*(.+)$/m.exec(match[1] ?? "") : null;
  const raw = nameMatch?.[1]?.trim().replace(/^["']|["']$/g, "");
  return raw || "skill";
}

async function findPendingProposalName(params: {
  agentId: string;
  workspaceDir: string;
  skillKey: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string | undefined> {
  try {
    // 提案查询在 service-query.ts，不在 service.ts（那个是写路径）。
    const manifest = await listSkillProposals({
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      ...(params.env ? { env: params.env } : {}),
    });
    // 1119（未安装技能不属于自进化）：只把「目标已安装」的 pending 提案列为
    // revise 候选。S3 的调用方按已装 usage 反查进来，skillKey 本身已装——但同
    // key 的 create 型提案（技能从未落盘）不能被顺手选中。引擎 revise 入口
    // 另有硬闸兜底，这里前置过滤避免把 run 烧在被拒的 mutation 上。
    const pending = manifest.proposals.find(
      (proposal) =>
        proposal.status === "pending" &&
        proposal.skillKey === params.skillKey &&
        proposal.kind === "update",
    );
    return pending?.id;
  } catch (error) {
    log.debug(`cannot list pending proposals: ${String(error)}`);
    return undefined;
  }
}

/**
 * 读每条命中会话的 transcript（算法 §4.4：复用 `formatSkillHistoryScanTranscript`
 * 全套机制 —— 80 条消息上限、头尾截断、8MB 文件大小闸、敏感信息 redact）。
 *
 * 主/子判定用 `sessionKey`（算法 C2）；老行该列为 NULL 时按 `sessionId` 兜底。
 */
async function collectDirectedSamples(params: {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  confirmed: readonly SkillConfirmedSession[];
}): Promise<SkillDirectedSample[]> {
  const { readSessionMessagesAsync } = await import("../../gateway/session-transcript-readers.js");
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const { isSubagentSessionKey } = await import("../../routing/session-key.js");
  const samples: SkillDirectedSample[] = [];
  for (const session of params.confirmed) {
    const sessionKey = session.sessionKey ?? session.sessionId;
    try {
      const messages = await readSessionMessagesAsync(
        {
          agentId: params.agentId,
          sessionId: session.sessionId,
          sessionKey,
          storePath,
        },
        { mode: "full", reason: "Skill Workshop directed review sample" },
      );
      if (messages.length === 0) {
        continue;
      }
      const transcript = formatSkillHistoryScanTranscript(
        messages,
        DIRECTED_REVIEW_MAX_TRANSCRIPT_CHARS,
      );
      if (!transcript.trim()) {
        continue;
      }
      samples.push({
        label: sessionKey,
        kind: isSubagentSessionKey(sessionKey) ? "subagent" : "main",
        updatedAt: new Date(session.lastUsedAtMs).toISOString(),
        transcript,
      });
    } catch (error) {
      log.debug(`cannot read directed review sample ${sessionKey}: ${String(error)}`);
    }
  }
  return samples;
}
