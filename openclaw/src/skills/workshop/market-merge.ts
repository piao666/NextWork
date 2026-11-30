import { prepareSystemAgentRunAdmission } from "../../agents/admitted-run-context.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { SessionManager } from "../../agents/sessions/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
/**
 * 2026-11-18 技能自进化 S5（算法 §4.7b）：技能市场更新时的融合。
 *
 * 场景（算法用户口述 + §4.7b 原文）：
 * 上游技能市场发了新版本，用户点「更新」——**当前实现是整目录覆盖**，本地
 * 自进化改过的内容会全丢。融合要解决的就是这一条。
 *
 * 流程：
 * ```
 * 点更新 → 弹窗确认 → 读本地 SKILL.md + 拉市场版 → 模型语义融合
 *   → 写回磁盘 → 若有 pending 提案，自动 revise 出超集
 * ```
 *
 * 关键点（研发第一版理解错的地方）：**弹窗与融合是无条件的**，pending 检查在
 * 最后一步，只决定要不要 revise 提案。因为磁盘上的版本可能早已被「已 applied
 * 的提案」改过——不是 pending 那种——只在有 pending 时融合，这些已生效的
 * 改进照样会被市场包覆盖。
 */
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { CommandLane } from "../../process/lanes.js";
// service-query.js 已在 service.ts 静态图内，动态导入无法真正懒加载，只会在
// tsdown 构建闸留下 INEFFECTIVE_DYNAMIC_IMPORT 判词，这里改成静态导入。
import { listSkillProposals } from "./service-query.js";

const log = createSubsystemLogger("skills/workshop");

const MERGE_TIMEOUT_MS = 5 * 60_000;
const MERGE_SESSION_SEGMENT = "skill-workshop-market-merge";

export type MarketMergeOutcome =
  | { status: "ok"; mergedContent: string; revisedProposalId?: string }
  | { status: "error"; error: string };

/**
 * 构造融合 prompt（纯函数，可单测）。
 *
 * 三方输入：
 * - 本地磁盘版本（含已 applied 的自进化改进）
 * - 市场版本（远程最新）
 * - 目标技能 key（输出必须是这个技能的完整正文）
 *
 * 输出契约：模型**只输出融合后的 SKILL.md 全文**，不要解释、不要代码围栏。
 */
export function buildMarketMergePrompt(params: {
  skillKey: string;
  localContent: string;
  marketContent: string;
}): string {
  return [
    `你正在把一个技能（\`${params.skillKey}\`）的本地版本与市场新版本做**语义级融合**。`,
    "",
    "背景：本地版本里可能有自进化产生的改进（新增步骤、纠错、格式约束等），",
    "市场版本是上游发布的新内容。直接覆盖本地会丢掉自进化成果，直接保留本地会丢掉上游更新。",
    "",
    "===== 本地版本（当前磁盘）=====",
    params.localContent,
    "",
    "===== 市场版本（远程最新）=====",
    params.marketContent,
    "",
    "===== 融合要求 =====",
    "",
    "1. 本地独有的段（自进化加的改进）→ 保留。",
    "2. 市场新增的段 → 并入。",
    "3. 冲突段 → 语义合并：两边都合理就融合；矛盾则保留两边并标注各自的适用场景。",
    "4. 保持原有的 frontmatter 结构与格式（`---` 分隔、name / description 字段）。",
    "5. 不要发明本地和市场都没有的内容。",
    "",
    "只输出融合后的完整 SKILL.md 全文。",
    "不要输出解释、不要用 ``` 代码围栏包裹、不要加任何前言后语。",
  ].join("\n");
}

/**
 * 从模型输出里剥掉可能被包上的代码围栏。
 *
 * 为什么需要：模型有时会无视「不要用围栏」的指令，输出 ```markdown ... ```。
 * 直接写盘会把围栏写进 SKILL.md，技能解析就坏了。
 */
export function stripMarkdownFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```[a-zA-Z]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return fenced?.[1]?.trim() ? fenced[1].trim() : trimmed;
}

/**
 * 跑一次融合（模型调用）。
 *
 * 失败语义（2026-11-17 用户拍板）：「如果融合失败，提示用户融合失败，让用户再次操作」——
 * 所以这里**不写盘、不兜底覆盖**，只把错误返回给调用方去弹提示。
 * 也不自动重试（连续失败会反复烧模型）。
 */
export async function mergeMarketSkillVersion(params: {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  localContent: string;
  marketContent: string;
  skillKey: string;
  workspaceDir: string;
}): Promise<MarketMergeOutcome> {
  if (!params.localContent.trim() || !params.marketContent.trim()) {
    return { status: "error", error: "本地版本或市场版本内容为空，无法融合" };
  }
  const prompt = buildMarketMergePrompt({
    skillKey: params.skillKey,
    localContent: params.localContent,
    marketContent: params.marketContent,
  });
  const modelRef = resolveDefaultModelForAgent({ cfg: params.config, agentId: params.agentId });
  const runId = `${MERGE_SESSION_SEGMENT}:${crypto.randomUUID()}`;
  const preparedRunAdmission = prepareSystemAgentRunAdmission(
    params.config,
    runId,
    params.agentId,
    "skill-workshop.market-merge",
  );
  let rawOutput = "";
  try {
    const sessionId = crypto.randomUUID();
    const sessionKey = `agent:${params.agentId}:${MERGE_SESSION_SEGMENT}:incognito-${sessionId}`;
    const { runEmbeddedAgent } = await import("../../agents/embedded-agent.js");
    const result = await runEmbeddedAgent({
      preparedRunAdmission,
      sessionId,
      sessionKey,
      sandboxSessionKey: sessionKey,
      sessionManager: SessionManager.inMemory(params.workspaceDir),
      // detached：融合 run 自身不产生 transcript，也不会再触发 agent_end 副作用。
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
      timeoutMs: MERGE_TIMEOUT_MS,
      runId,
      // 纯文本融合，不需要任何工具。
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
    log.warn(`market merge failed for ${params.skillKey}: ${String(error)}`);
    return { status: "error", error: `融合失败：${String(error)}` };
  } finally {
    preparedRunAdmission.close();
  }
  const mergedContent = stripMarkdownFence(rawOutput);
  if (!mergedContent.trim()) {
    return { status: "error", error: "融合失败：模型未返回有效内容" };
  }
  // 融合结果的最后一道闸：必须还能被解析成 SKILL.md（有 frontmatter）。
  if (!/^---\r?\n[\s\S]*?\r?\n---/.test(mergedContent)) {
    return { status: "error", error: "融合失败：模型输出不是合法的 SKILL.md" };
  }
  return { status: "ok", mergedContent };
}

/**
 * 融合完成后，若该技能有 pending 提案，自动 revise 出超集。
 *
 * 算法 §4.7b 原文：「如果当前进化中恰好包含当前更新的 skill，需要在最新的基线
 * 版本的 skill 上，重新判定一下进化依据是否适用于当前的 skill」——
 * 即 revise 时把**融合后的新正文**作为提案内容，原提案的 evidence 保留
 * （它描述的是「为什么要改」，仍然成立；只是基线变了）。
 */
export async function revisePendingProposalAfterMerge(params: {
  agentId: string;
  workspaceDir: string;
  skillKey: string;
  mergedContent: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string | undefined> {
  try {
    const manifest = await listSkillProposals({
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      ...(params.env ? { env: params.env } : {}),
    });
    // 1119（未安装技能不属于自进化）：同款过滤——融合 revise 只作用于 update 型
    // （目标已装）提案；create 型提案（目标未落盘）交用户工坊处理。
    const pending = manifest.proposals.find(
      (proposal) =>
        proposal.status === "pending" &&
        proposal.kind === "update" &&
        (proposal.skillKey === params.skillKey || proposal.skillName === params.skillKey),
    );
    if (!pending) {
      return undefined;
    }
    const { reviseSkillProposal } = await import("./service.js");
    const revised = await reviseSkillProposal({
      workspaceDir: params.workspaceDir,
      agentId: params.agentId,
      proposalId: pending.id,
      content: params.mergedContent,
      evidence: "marketplace-merge: 融合后的新基线",
      ...(params.env ? { env: params.env } : {}),
    });
    return revised.record.id;
  } catch (error) {
    // revise 失败不影响「融合已写盘」这个主结果 —— 只是提案没跟上新基线。
    log.warn(`revise after market merge failed for ${params.skillKey}: ${String(error)}`);
    return undefined;
  }
}
