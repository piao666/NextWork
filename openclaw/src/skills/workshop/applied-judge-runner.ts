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
import { isRecord } from "@openclaw/normalization-core/record-coerce";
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
  extractReplyText,
  extractToolCalls,
  parseAppliedVerdicts,
  renderToolSteps,
  resolveSkillReadAnchorOrdinal,
  sliceToolStepsAfterAnchor,
} from "./applied-model-judge.js";
import { writeSkillUsageAppliedVerdicts } from "./curator.js";

const APPLIED_JUDGE_TIMEOUT_MS = 120_000;
/**
 * 1122：判定失败的重试预算（10s / 30s，最多两次）。
 *
 * 现场（1122 用户自测）：网关在重启窗口处于 draining 时，run 结束触发的判定
 * run 被 `GatewayDrainingError` 直接拒绝——判定失败只 warn 就把这次证据永久
 * 丢在 NULL（无补判入口）。用户重建 runtime / 升级应用时会反复碰到。
 * draining 通常持续几秒到几十秒，延迟重试即可覆盖；判定输入（prompt/正文/
 * 工具序列）全部在内存，重试无需重新读盘。
 */
const APPLIED_JUDGE_RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000];

/** 只重试瞬时性错误（网关 draining / 连接抖动）；认证、参数等永久错误不重试。 */
function isRetryableJudgeError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /draining|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|timed? ?out/i.test(text);
}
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
  /** run 的 sessionKey（回写 `skill_usage_sessions.session_id` 的兜底）。 */
  sessionKey: string;
  /**
   * 会话实例 id（裸 UUID）。1122 第二层根因：明细插入侧（curator.recordSkillUsage）
   * 的 `session_id` 优先存 UUID、仅缺 sessionId 时才退 sessionKey；判定回写此前
   * 固定用 sessionKey，两串不相等 → UPDATE WHERE 永远 0 行命中，verdict 落不了库。
   * 回写必须镜像插入侧的兜底链：`sessionId || sessionKey`。
   */
  sessionId?: string;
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
 * 判定输入的形状摘要：`角色:块类型[字段名,字段名]/块类型[...]`，按出现顺序。
 * 只用于日志 —— 不含任何正文，避免把对话内容写进日志。
 */
export function describeMessageBlockShapes(messages: readonly unknown[]): string {
  return messages
    .flatMap((message) => {
      if (!isRecord(message)) {
        return ["?:?"];
      }
      const role = typeof message.role === "string" ? message.role : "?";
      if (!Array.isArray(message.content)) {
        return [`${role}:(non-array)`];
      }
      return message.content.map((block: unknown) => {
        if (!isRecord(block)) {
          return `${role}:?`;
        }
        const type = typeof block.type === "string" ? block.type : "?";
        return `${role}:${type}[${Object.keys(block).sort().join(",")}]`;
      });
    })
    .join("/");
}

/**
 * 判定一次 run（fire-and-forget 调用方，不要 await —— 它是观测性副作用）。
 *
 * 门控（算法 §1 判定分流）：
 * - 本 run 没触发任何 skill.used ⇒ 一个候选都没有，直接返回（not-involved）；
 * - 触发过但**没有 read 锚点**（比如 command 激活、路径对不上）⇒ 该技能不判定，
 *   行保持 pending。
 */
export async function runSkillAppliedJudge(params: AppliedJudgeParams): Promise<void> {
  // 1201（漏判定位）：下面每个「静默 return」都补一行 info —— 判定是 fire-and-forget
  // 副作用，早退不留痕 ⇒ 现场 52 行 usage 里 31 行永久 pending（60%），日志里却
  // 一条线索都没有，无法区分卡在哪道门。日志只记路径形态与计数，不记技能正文。
  const judgeTrace = `[applied-judge] session=${params.sessionId?.trim() || params.sessionKey} `;
  const toolCalls = extractToolCalls(params.messages);
  // 2026-12-09：判定输入的形状留痕。只记「每个内容块的类型与字段名」，不记正文 ——
  // 此前排查「回复文本为什么没被当依据」时，日志里完全看不到判定到底收到了什么。
  log.info(
    `${judgeTrace}input shape: messages=${params.messages.length}` +
      ` blocks=${describeMessageBlockShapes(params.messages)}`,
  );
  if (toolCalls.length === 0) {
    log.info(`${judgeTrace}skip: no tool calls in message snapshot`);
    return;
  }
  const candidates: JudgeCandidate[] = [];
  const noAnchor: string[] = [];
  const noFile: string[] = [];
  for (const skill of params.usedSkills) {
    const skillFile = skill.skillFile?.trim();
    if (!skillFile) {
      noFile.push(skill.name);
      continue;
    }
    const anchor = resolveSkillReadAnchorOrdinal(toolCalls, skillFile);
    if (anchor === undefined) {
      // 没有 read 锚点 = 判定链路的输入不成立（比如 command 激活）。不判，保持 pending。
      noAnchor.push(`${skill.name}(activation=${skill.activation})`);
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
    // 锚点没匹配上时，把「本 run 实际 read 过的 path」一并列出 —— 锚点判定是
    // path.resolve(read.path) === path.resolve(skillFile) 的字面比对，symlink /
    // 目录切换 / 相对路径都会让它不等。只记路径，不记内容。
    const readPaths = toolCalls.flatMap((call) => {
      const raw = (call.args as Record<string, unknown> | undefined)?.path;
      return typeof raw === "string" ? [raw] : [];
    });
    log.info(
      `${judgeTrace}skip: no judge candidate (usedSkills=${params.usedSkills.length} toolCalls=${toolCalls.length}` +
        `${noFile.length ? ` noSkillFile=[${noFile.join(",")}]` : ""}` +
        `${noAnchor.length ? ` noReadAnchor=[${noAnchor.join(",")}]` : ""}` +
        ` readPaths=[${readPaths.join(" | ")}])`,
    );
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
  const noBody: string[] = [];
  const encrypted: string[] = [];
  for (const candidate of candidates) {
    // 1119（加密分支合并对齐）：加密技能不参与 applied 判定——与工坊三道闸
    // （G1/G2/G3，加密分支 98de72b23）同一口径。磁盘是 OCENC1 密文，读进判定
    // prompt 只会把密文喂给模型（判定必然失败或泄漏密文形态）；加密技能的
    // read 由引擎 read wrapper 虚拟供给解密内容，判定链路拿不到那份。
    if (isEncryptedSkillFileSync(candidate.skillFile)) {
      log.info(`applied judge: skip encrypted skill ${candidate.skillFile}`);
      encrypted.push(candidate.skillKey);
      continue;
    }
    let content: string | null = null;
    try {
      content = await readWorkspaceSkillFile(candidate.skillFile);
    } catch (error) {
      log.warn(`applied judge: cannot read ${candidate.skillFile}: ${String(error)}`);
    }
    if (!content?.trim()) {
      noBody.push(candidate.skillKey);
      continue;
    }
    judgeInputs.push({
      ...candidate,
      skillContent: content,
      toolSteps: sliceToolStepsAfterAnchor(renderedSteps, candidate.readAnchorOrdinal),
    });
  }
  if (judgeInputs.length === 0) {
    log.info(
      `${judgeTrace}skip: no judge input (candidates=${candidates.length} encrypted=${encrypted.length}` +
        `${noBody.length ? ` noBody=[${noBody.join(",")}]` : ""})`,
    );
    return;
  }

  // 【2026-12-09 算法口径】读取技能后没有工具调用的技能（写诗、写文案等直接作答型），
  // 用模型的回复文本作为判定依据。回复从同一份消息快照里取，只取 assistant 的 text 块。
  const prompt = buildAppliedJudgePrompt({
    skills: judgeInputs,
    replyText: extractReplyText(params.messages),
  });
  const modelRef =
    params.modelRef ?? resolveDefaultModelForAgent({ cfg: params.config, agentId: params.agentId });

  /**
   * 1122：单次判定尝试。失败且属于瞬时性错误（draining / 连接抖动）时，
   * 按 APPLIED_JUDGE_RETRY_DELAYS_MS 延迟重试（fire-and-forget，不阻塞调用方）。
   * runId / session / admission 每次尝试都重新生成，避免复用已失败的凭据。
   */
  const attemptJudgeRun = async (attempt: number): Promise<void> => {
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
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const retryDelayMs = APPLIED_JUDGE_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs !== undefined && isRetryableJudgeError(error)) {
        // 1122：draining / 抖动属于瞬时性失败——证据行保持在 pending，延迟重试
        // 补判；判定输入全在内存闭包里，重试无需重新读盘。
        log.warn(
          `applied judge run failed (attempt ${attempt + 1}/${APPLIED_JUDGE_RETRY_DELAYS_MS.length + 1}), retrying in ${retryDelayMs / 1000}s: ${detail}`,
        );
        setTimeout(() => {
          void attemptJudgeRun(attempt + 1).catch((retryError: unknown) => {
            log.warn(`applied judge retry threw: ${String(retryError)}`);
          });
        }, retryDelayMs);
        return;
      }
      // 判定失败：行保持 pending（applied_status 仍为 NULL），下次 run 再判。
      log.warn(`applied judge run failed: ${detail}`);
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
      // 1201：debug 升 info —— 这一支同样让行永久 pending，排查时必须看得见。
      log.info(
        `${judgeTrace}no parseable verdict (skills=${judgeInputs.map((i) => i.skillKey).join(",")} rawChars=${rawOutput.length})`,
      );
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
          sessionId: params.sessionId?.trim() || params.sessionKey,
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
    // 1201：writes>0 但 written=0 = 判定跑了、结论也有了，却一行都没回写上
    // （WHERE 的 skill_file / session_id 与插入侧对不上）。这一支最隐蔽，必留痕。
    if (written < writes.length) {
      log.info(
        `${judgeTrace}verdict write miss: expected=${writes.length} written=${written} targets=[${writes
          .map((w) => `${w.skillFile} @ ${w.sessionId}`)
          .join(" | ")}]`,
      );
    }
  };

  await attemptJudgeRun(0);
}