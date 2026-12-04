/**
 * Cron entry point for the autonomous skill history scan: resolves the scan
 * direction from durable state, then delegates to the shared history-scan core.
 */
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { listSkillHistoryScanAgentIds } from "../../cron/skill-history-scan-monitor.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import {
  historyScanStateKey,
  historyScanStore,
  isStoredHistoryScanState,
  type SkillHistoryScanDirection,
} from "./history-scan-state.js";
import { runSkillHistoryScan } from "./history-scan.js";


/**
 * 一次扫描任务执行完，交给 cron 框架的结果。
 *
 * 【2026-12-04】新增 `reviewedSessions` / `ideasFound`：本次执行**真正**审阅的会话数
 * 与产出的提案数。此前入口对「审了 20 个会话出了 3 条提案」和「没有候选、什么都没做」
 * 一律返回同一句 `"ok"`，客户端收到完成事件后无从分辨，只能每次都刷新提案列表
 * （测试档 1 分钟周期 × 13 个工作区 ⇒ 每 4~5 秒一次刷新请求持续打向引擎）。
 * 现在这两个数会随完成事件带出去，客户端据此决定要不要刷新：都是 0 就不刷。
 */
export type SkillHistoryScanRunOutcome = {
  status: "ok" | "skipped";
  summary: string;
  /** 本次执行审阅的会话数（所有工作区之和；空转为 0）。 */
  reviewedSessions: number;
  /** 本次执行产出的提案数（所有工作区之和；空转为 0）。 */
  ideasFound: number;
  /** 本次执行扫描过的工作区数。 */
  scannedWorkspaces: number;
};

/** 单个工作区的本次执行结果（由 lastScanAt 是否变化判定「真的跑了一次」）。 */
type WorkspaceScanDelta = { ran: boolean; reviewed: number; ideas: number };

/**
 * 执行一次扫描并返回该工作区的本次增量。
 *
 * 为什么不能直接看返回值里的 `lastScanIdeas`：没有候选会话时，扫描核心返回的是
 * **上一轮状态的拷贝**，`lastScanIdeas` 是上一轮的数字而不是 0；恢复一次被中断的
 * 扫描时则走另一条路径，只把中断前已算出的提案数补进总数、不更新 `lastScanAt`。
 * 两种情况都没有产生新提案，所以判据取 `lastScanAt` 是否变化：变了才算真跑了一次。
 */
async function runSkillHistoryScanOnce(params: {
  config: OpenClawConfig;
  agentId: string;
  env?: NodeJS.ProcessEnv;
  abortSignal?: AbortSignal;
}): Promise<WorkspaceScanDelta> {
  params.abortSignal?.throwIfAborted();
  const workspaceDir = canonicalizePath(
    resolveAgentWorkspaceDir(params.config, params.agentId, params.env),
  );
  const direction = resolveHistoryScanDirection({
    config: params.config,
    agentId: params.agentId,
    workspaceDir,
    ...(params.env ? { env: params.env } : {}),
  });
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const stateKey = historyScanStateKey(params.agentId, workspaceDir, storePath);
  const previous = historyScanStore(params.env).lookup(stateKey);
  const previousScanAt = isStoredHistoryScanState(previous) ? previous.lastScanAt : undefined;

  await runSkillHistoryScan({
    agentId: params.agentId,
    config: params.config,
    workspaceDir,
    direction,
    ...(params.env ? { env: params.env } : {}),
  });

  const next = historyScanStore(params.env).lookup(stateKey);
  if (!isStoredHistoryScanState(next) || next.lastScanAt === previousScanAt) {
    // 没有候选会话（返回上一轮的拷贝），或只是恢复了一次被中断的扫描：没有新产出。
    return { ran: false, reviewed: 0, ideas: 0 };
  }
  return { ran: true, reviewed: next.lastScanReviewed, ideas: next.lastScanIdeas };
}

/**
 * 全局扫描任务的执行入口（2026-12-04）：依次扫描所有工作区。
 *
 * 合并前每个工作区各有一个 cron job，各自完成、各自发完成事件；现在只有一个任务，
 * 执行时按工作区逐个跑。单个工作区失败不影响其余工作区（与合并前各任务互不影响一致）。
 * `agentId` 参数保留以兼容 cron 框架的调用签名，实际不再决定扫描范围。
 */
export async function runSkillHistoryScanForAllAgents(params: {
  config: OpenClawConfig;
  agentId?: string;
  env?: NodeJS.ProcessEnv;
  abortSignal?: AbortSignal;
}): Promise<
  | SkillHistoryScanRunOutcome
  | { status: "error"; summary: string; error: string }
> {
  params.abortSignal?.throwIfAborted();
  // The interval is the only switch: exactly 0 disables the scan. Sub-day values
  // are legitimate (the client's 3/5/10-minute test intervals), so this must not
  // use a `< 1` test — that would treat every minute preset as "disabled".
  // A disabled interval should not have converged a job at all, so treat it as a
  // no-op instead of running a scan.
  if (resolveSkillWorkshopConfig(params.config).autonomous.historyScanIntervalDays <= 0) {
    return {
      status: "skipped",
      summary: "skill history scan disabled",
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 0,
    };
  }
  const agentIds = listSkillHistoryScanAgentIds(params.config);
  let reviewedSessions = 0;
  let ideasFound = 0;
  let scannedWorkspaces = 0;
  const failures: string[] = [];
  for (const agentId of agentIds) {
    try {
      const delta = await runSkillHistoryScanOnce({ ...params, agentId });
      if (!delta.ran) continue;
      scannedWorkspaces += 1;
      reviewedSessions += delta.reviewed;
      ideasFound += delta.ideas;
    } catch (error) {
      // 记下来继续扫下一个工作区；有任何一个失败，整体按 error 上报，summary 带上失败明细。
      failures.push(`${agentId}: ${String(error)}`);
    }
  }
  if (failures.length > 0) {
    const summary = `Skill history scan failed for ${failures.length} workspace(s): ${failures.join(" | ")}`;
    return { status: "error", summary, error: summary };
  }
  return {
    status: "ok",
    summary:
      `skill history scan completed: workspaces=${scannedWorkspaces}`
      + ` reviewedSessions=${reviewedSessions} ideasFound=${ideasFound}`,
    reviewedSessions,
    ideasFound,
    scannedWorkspaces,
  };
}

/** 兼容旧调用方：只扫描一个工作区（手动触发/单测用）。 */
export async function runSkillHistoryScanForAgent(params: {
  config: OpenClawConfig;
  agentId: string;
  env?: NodeJS.ProcessEnv;
  /**
   * Accepted for parity with the other cron runners. The scan core does not
   * thread cancellation into its embedded-agent run yet, so an abort only
   * prevents a scan from starting.
   */
  abortSignal?: AbortSignal;
}): Promise<
  | { status: "ok" | "skipped"; summary: string }
  | { status: "error"; summary: string; error: string }
> {
  params.abortSignal?.throwIfAborted();
  // The interval is the only switch: exactly 0 disables the scan. Sub-day values
  // are legitimate (the client's 3/5/10-minute test intervals), so this must not
  // use a `< 1` test — that would treat every minute preset as "disabled".
  // A disabled interval should not have converged a job at all, so treat it as a
  // no-op instead of running a scan.
  if (resolveSkillWorkshopConfig(params.config).autonomous.historyScanIntervalDays <= 0) {
    return { status: "skipped", summary: "skill history scan disabled" };
  }
  try {
    // 2026-11-20（算法口径：单一链路）：撤掉独立的定向回溯触发（原管线 B）。
    // 新链路 = 上月 A 的全套机制原样保留（时间窗口/批次/翻页/游标/LLM 审阅
    // 出提案）+ 候选门槛从旧的 read 暴力计数换成 S1 判定的 confirmed ≥3
    // （listHistoryScanCandidates 内过滤）。达标技能的深度分析由审阅官在
    // 同一个审阅 run 里看样本完成，不再另起一条触发链。
    await runSkillHistoryScanOnce(params);
    return { status: "ok", summary: "skill history scan completed" };
  } catch (error) {
    const workspaceDir = canonicalizePath(
      resolveAgentWorkspaceDir(params.config, params.agentId, params.env),
    );
    const summary = `Skill history scan failed for ${workspaceDir}: ${String(error)}`;
    return { status: "error", summary, error: summary };
  }
}


function resolveHistoryScanDirection(params: {
  config: OpenClawConfig;
  agentId: string;
  workspaceDir: string;
  env?: NodeJS.ProcessEnv;
}): SkillHistoryScanDirection {
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const stored = historyScanStore(params.env).lookup(
    historyScanStateKey(params.agentId, params.workspaceDir, storePath),
  );
  const state = isStoredHistoryScanState(stored) ? stored : undefined;
  // The public status projection strips `pending`, so read the raw store to spot
  // an interrupted batch: the core rejects a direction flip until it finishes.
  if (state?.pending) {
    return state.pending.direction;
  }
  if (!state?.hasScanned) {
    return "older";
  }
  // Same three-state rule the Control UI applies when the user scans manually.
  return state.hasMore ? "older" : "newer";
}
