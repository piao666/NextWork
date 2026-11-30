/**
 * 2026-11-17 技能自进化 S2→S3 的**接线点**（算法 §4.1 触发 + §5 S2/S3 分界）。
 *
 * 判定链路（S1）在 run 结束时把 applied 结论落进 `skill_usage_sessions`；
 * 本模块负责**读**那份数据、判断哪个技能达标、拉起定向回溯（S3）。
 *
 * 为什么要单独一文件：cron 的 tick 是「轻量 DB 查询」——算法 §4.1 明确「一次 DB
 * 聚合查询，不拉起模型」。把「查 → 判 → 选定候选」放在这里，模型 run 在
 * `directed-review-run.ts`，两边职责不混。
 */
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { canonicalizePath } from "../../agents/utils/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import { isSkillEvolutionTriggered, listTrackedSkillFiles } from "./curator.js";
import { runSkillDirectedReview, type DirectedReviewOutcome } from "./directed-review-run.js";

const log = createSubsystemLogger("skills/workshop");

/** 单轮 cron tick 最多拉起几条定向回溯 run（防止一次烧穿余额）。 */
const MAX_DIRECTED_REVIEWS_PER_TICK = 2;

type SkillCandidate = {
  skillFile: string;
  basis: "confirmed" | "cold-start";
  value: number;
};

/**
 * 枚举本机所有「已达标」的技能。
 *
 * 数据源是 `skill_usage_sessions` 里出现过的 skill_file（有明细才可能达标），
 * 再逐个查阈值。数量级：一个 workspace 的已装技能通常几十个，逐条查可接受；
 * 达标技能才会进候选，通常 0~2 个。
 *
 * 只返回**当前仍存在于磁盘上**的技能：技能删了但明细还在时，定向回溯读不到
 * SKILL.md 正文，拉起来也是空跑。
 */
export function listSkillEvolutionCandidates(params: {
  agentId: string;
  config: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
}): SkillCandidate[] {
  void params.agentId;
  const skillFiles = listTrackedSkillFiles(params.env ? { env: params.env } : {});
  const candidates: SkillCandidate[] = [];
  for (const skillFile of skillFiles) {
    const verdict = isSkillEvolutionTriggered({ skillFile }, params.env ? { env: params.env } : {});
    if (!verdict.triggered) {
      continue;
    }
    candidates.push({ skillFile, basis: verdict.basis, value: verdict.value });
  }
  // 2026-11-25 注释修订（对齐《自进化对接方案》§一/§三）：原注释「confirmed
  // 口径优先于冷启动口径（后者是过渡兜底）」已过时——冷启动 1120 拍板撤除
  // （单一链路），isSkillEvolutionTriggered 的 basis 恒为 "confirmed"，此排序
  // 分支实际不再区分口径，仅按 value 降序。保留结构兼容，勿据旧注释恢复冷启动。
  return candidates.toSorted((left, right) => {
    if (left.basis !== right.basis) {
      return left.basis === "confirmed" ? -1 : 1;
    }
    return right.value - left.value;
  });
}

/**
 * cron tick 入口：找出达标的技能，逐个拉起定向回溯。
 *
 * 返回汇总，便于 cron 日志观察「这一枪做了多少事」。
 */
export async function runSkillDirectedReviewsForAgent(params: {
  config: OpenClawConfig;
  agentId: string;
  env?: NodeJS.ProcessEnv;
  abortSignal?: AbortSignal;
}): Promise<
  | { status: "ok"; reviewed: number; outcomes: DirectedReviewOutcome[] }
  | { status: "skipped"; summary: string }
  | { status: "error"; summary: string; error: string }
> {
  params.abortSignal?.throwIfAborted();
  // 与历史扫描共用同一个开关：`autonomous.mode === "off"` 或周期为 0 时不跑。
  const workshop = resolveSkillWorkshopConfig(params.config);
  if (workshop.autonomous.mode === "off") {
    return { status: "skipped", summary: "skill workshop autonomous mode is off" };
  }
  const workspaceDir = canonicalizePath(
    resolveAgentWorkspaceDir(params.config, params.agentId, params.env),
  );
  const candidates = listSkillEvolutionCandidates({
    agentId: params.agentId,
    config: params.config,
    ...(params.env ? { env: params.env } : {}),
  });
  if (candidates.length === 0) {
    return { status: "ok", reviewed: 0, outcomes: [] };
  }
  const outcomes: DirectedReviewOutcome[] = [];
  for (const candidate of candidates.slice(0, MAX_DIRECTED_REVIEWS_PER_TICK)) {
    params.abortSignal?.throwIfAborted();
    const outcome = await runSkillDirectedReview({
      agentId: params.agentId,
      config: params.config,
      workspaceDir,
      skillFile: candidate.skillFile,
      ...(params.env ? { env: params.env } : {}),
      ...(params.abortSignal ? { abortSignal: params.abortSignal } : {}),
    });
    outcomes.push(outcome);
    if (outcome.status === "error") {
      log.warn(`directed review for ${candidate.skillFile} failed: ${outcome.error}`);
    }
  }
  return { status: "ok", reviewed: outcomes.length, outcomes };
}
