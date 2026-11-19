/**
 * 2026-11-17 技能自进化 S1：applied 判定的执行体。
 *
 * 与 `applied-model-judge.ts`（纯函数）的分工：
 * - 纯函数层：从消息快照截工具调用序列、找锚点、构造 prompt、解析结论；
 * - 本文件：拿 run 结束时的上下文，读 SKILL.md 正文，起一个 detached 模型 run，
 *   把结论回写 `skill_usage_sessions`。
 *
 * 挂点是 `agent-end-side-effects.ts`，与「即时经验审阅」同一个收口 —— 两者都是
 * run 结束时的观测性副作用，失败只 warn，绝不改变已经完成的 run 的结果。
 *
 * 为什么用 detached run（`sessionPersistence: "detached"`）：
 * `attempt-finalize.ts:385` 对 detached 的 attempt 跳过 `agent_end` 副作用，所以
 * 判定 run 本身不会再触发一次判定 —— 天然防递归，不需要额外闸门。
 */
import { randomUUID } from "node:crypto";
import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { CommandLane } from "../../process/lanes.js";
import { isEncryptedSkillFileSync } from "../loading/skill-crypto.js";
import type { RunSkillUsage } from "../runtime/run-usage.js";
import {
  appliedVerdictToStatus,
  buildAppliedJudgePrompt,
  extractToolCalls,
  parseAppliedVerdicts,
  renderToolSteps,
  resolveSkillReadAnchorOrdinal,
  sliceToolStepsAfterAnchor,
} from "./applied-model-judge.js";
import { writeSkillUsageAppliedVerdicts } from "./curator.js";

const APPLIED_JUDGE_TIMEOUT_MS = 120_000;
const APPLIED_JUDGE_SESSION_SEGMENT = "skill-workshop-applied-judge";
const log = createSubsystemLogger("skills/workshop");

export type AppliedJudgeParams = {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  /** run 结束时的消息快照（`agent_end` 事件的 messages）。 */
  messages: readonly unknown[];
  /** 本 run 触发了 skill.used 的全部技能（`consumeRunSkillUsage` 的产物）。 */
  usedSkills: readonly RunSkillUsage[];
  /** run 的 sessionKey（回写 `skill_usage_sessions.session_id` 用）。 */
  sessionKey: string;
  workspaceDir: string;
  /** 根会话归因（沿 spawnedBy 回溯；拿不到时 undefined）。 */
  rootSessionId?: string;
  /** 模型覆盖（测试注入用；生产走 `resolveDefaultModelForAgent`）。 */
  modelRef?: { model: string; provider: string };
};

type JudgeCandidate = {
  skillFile: string;
  skillKey: string;
  skillName: string;
  readAnchorOrdinal: number;
};

/**
 * 判定一次 run（fire-and-forget 调用方，不要 await —— 它是观测性副作用）。
 *
 * 门控（算法 §1 判定分流）：
 * - 本 run 没触发任何 skill.used ⇒ 一个候选都没有，直接返回（not-involved）；
 * - 触发过但**没有 read 锚点**（比如 command 激活、路径对不上）⇒ 该技能不判定，
 *   行保持 pending。
 */
export async function runSkillAppliedJudge(params: AppliedJudgeParams): Promise<void> {
  const toolCalls = extractToolCalls(params.messages);
  if (toolCalls.length === 0) {
    return;
  }
  const candidates: JudgeCandidate[] = [];
  for (const skill of params.usedSkills) {
    const skillFile = skill.skillFile?.trim();
    if (!skillFile) {
      continue;
    }
    const anchor = resolveSkillReadAnchorOrdinal(toolCalls, skillFile);
    if (anchor === undefined) {
      // 没有 read 锚点 = 判定链路的输入不成立（比如 command 激活）。不判，保持 pending。
      continue;
    }
    candidates.push({
      skillFile,
      skillKey: skill.name,
      skillName: skill.name,
      readAnchorOrdinal: anchor,
    });
  }
  if (candidates.length === 0) {
    return;
  }

  // 读 SKILL.md 正文（判定基准）。读不到的技能直接跳过，不拿空正文去判。
  const { readWorkspaceSkillFile } =
    await import("../../skills/lifecycle/workspace-skill-write.js");
  const renderedSteps = renderToolSteps(toolCalls);
  const judgeInputs: Array<
    JudgeCandidate & {
      skillContent: string;
      toolSteps: ReturnType<typeof sliceToolStepsAfterAnchor>;
    }
  > = [];
  for (const candidate of candidates) {
    // 1119（加密分支合并对齐）：加密技能不参与 applied 判定——与工坊三道闸
    // （G1/G2/G3，加密分支 98de72b23）同一口径。磁盘是 OCENC1 密文，读进判定
    // prompt 只会把密文喂给模型（判定必然失败或泄漏密文形态）；加密技能的
    // read 由引擎 read wrapper 虚拟供给解密内容，判定链路拿不到那份。
    if (isEncryptedSkillFileSync(candidate.skillFile)) {
      log.info(`applied judge: skip encrypted skill ${candidate.skillFile}`);
      continue;
    }
    let content: string | null = null;
    try {
      content = await readWorkspaceSkillFile(candidate.skillFile);
    } catch (error) {
      log.warn(`applied judge: cannot read ${candidate.skillFile}: ${String(error)}`);
    }
    if (!content?.trim()) {
      continue;
    }
    judgeInputs.push({
      ...candidate,
      skillContent: content,
      toolSteps: sliceToolStepsAfterAnchor(renderedSteps, candidate.readAnchorOrdinal),
    });
  }
  if (judgeInputs.length === 0) {
    return;
  }

  const prompt = buildAppliedJudgePrompt({ skills: judgeInputs });
  const modelRef =
    params.modelRef ?? resolveDefaultModelForAgent({ cfg: params.config, agentId: params.agentId });
  const runId = `${APPLIED_JUDGE_SESSION_SEGMENT}:${randomUUID()}`;
  const preparedRunAdmission = prepareSystemAgentRunAdmission(
    params.config,
    runId,
    params.agentId,
    "skill-workshop.applied-judge",
  );
  let rawOutput = "";
  try {
    const sessionId = randomUUID();
    const sessionKey = `agent:${params.agentId}:${APPLIED_JUDGE_SESSION_SEGMENT}:incognito-${sessionId}`;
    const { runEmbeddedAgent } = await import("../../agents/embedded-agent.js");
    const result = await runEmbeddedAgent({
      preparedRunAdmission,
      sessionId,
      sessionKey,
      sandboxSessionKey: sessionKey,
      sessionManager: SessionManager.inMemory(params.workspaceDir),
      sessionPersistence: "detached",
      agentId: params.agentId,
      trigger: "manual",
      lane: CommandLane.SkillWorkshopReview,
      agentHarnessId: "openclaw",
      agentHarnessRuntimeOverride: "openclaw",
      workspaceDir: params.workspaceDir,
      config: params.config,
      prompt,
      provider: modelRef.provider,
      model: modelRef.model,
      modelSelectionLocked: true,
      modelFallbacksOverride: [],
      timeoutMs: APPLIED_JUDGE_TIMEOUT_MS,
      runId,
      // 判定 run 不需要任何工具：模型只读 prompt 里的序列，直接回答。
      toolsAllow: [],
      disableTrajectory: true,
      bootstrapContextMode: "lightweight",
      skillsSnapshot: { prompt: "", skills: [] },
      verboseLevel: "off",
      reasoningLevel: "off",
      suppressToolErrorWarnings: true,
    });
    rawOutput = (result.payloads ?? [])
      .filter((payload) => !payload.isError && typeof payload.text === "string")
      .map((payload) => payload.text as string)
      .join("\n");
  } catch (error) {
    // 判定失败：行保持 pending（applied_status 仍为 NULL），下次 run 再判。
    log.warn(`applied judge run failed: ${String(error)}`);
    return;
  } finally {
    preparedRunAdmission.close();
  }

  const verdicts = parseAppliedVerdicts(
    rawOutput,
    judgeInputs.map((input) => input.skillKey),
  );
  if (verdicts.size === 0) {
    // 输出里一个可识别的结论都没有 —— 保持 pending，不做乐观假设。
    log.debug("applied judge produced no parseable verdicts");
    return;
  }
  const writes = judgeInputs.flatMap((input) => {
    const verdict = verdicts.get(input.skillKey);
    if (!verdict) {
      return [];
    }
    return [
      {
        skillFile: input.skillFile,
        sessionId: params.sessionKey,
        status: appliedVerdictToStatus(verdict),
        evidence: JSON.stringify({
          judge: "applied-model-judge",
          verdict,
          anchorOrdinal: input.readAnchorOrdinal,
          stepCount: input.toolSteps.length,
        }),
        rootSessionId: params.rootSessionId ?? null,
      },
    ];
  });
  const written = writeSkillUsageAppliedVerdicts({ verdicts: writes });
  log.debug(`applied judge wrote ${written} verdict(s)`);
}
