/**
 * Cron entry point for the autonomous skill history scan: resolves the scan
 * direction from durable state, then delegates to the shared history-scan core.
 */
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import {
  historyScanStateKey,
  historyScanStore,
  isStoredHistoryScanState,
  type SkillHistoryScanDirection,
} from "./history-scan-state.js";
import { runSkillHistoryScan } from "./history-scan.js";

const log = createSubsystemLogger("skills/workshop");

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
  const workspaceDir = canonicalizePath(
    resolveAgentWorkspaceDir(params.config, params.agentId, params.env),
  );
  try {
    const direction = resolveHistoryScanDirection({
      config: params.config,
      agentId: params.agentId,
      workspaceDir,
      ...(params.env ? { env: params.env } : {}),
    });
    await runSkillHistoryScan({
      agentId: params.agentId,
      config: params.config,
      workspaceDir,
      direction,
      ...(params.env ? { env: params.env } : {}),
    });
    // 2026-11-17 技能自进化 S2→S3：同一次 cron tick 里接着做定向回溯。
    // 产品流程图口径是「扫描频率只负责多长时间扫一次」—— 一次 tick 同时驱动
    // 「历史扫描找新提案」和「定向回溯改进已确认技能」，共用一个开关与周期。
    // 定向回溯失败不改变历史扫描的成功结论（它自己的 error 只进日志/汇总）。
    const directed = await runDirectedReviewsAfterScan(params);
    const directedSummary =
      directed.status === "ok" && directed.reviewed > 0
        ? `; directed reviews: ${directed.reviewed}`
        : "";
    return { status: "ok", summary: `skill history scan completed${directedSummary}` };
  } catch (error) {
    const summary = `Skill history scan failed for ${workspaceDir}: ${String(error)}`;
    return { status: "error", summary, error: summary };
  }
}

/**
 * 历史扫描之后跑一轮定向回溯。
 *
 * 刻意吞掉所有异常：定向回溯是**增量优化**，它失败不该把整轮 cron 判成 error
 * （那会让用户看到「历史扫描失败」的假报障）。
 */
async function runDirectedReviewsAfterScan(params: {
  config: OpenClawConfig;
  agentId: string;
  env?: NodeJS.ProcessEnv;
  abortSignal?: AbortSignal;
}): Promise<{ status: "ok" | "skipped"; reviewed: number }> {
  try {
    const { runSkillDirectedReviewsForAgent } = await import("./directed-review-cron.js");
    const result = await runSkillDirectedReviewsForAgent({
      config: params.config,
      agentId: params.agentId,
      ...(params.env ? { env: params.env } : {}),
      ...(params.abortSignal ? { abortSignal: params.abortSignal } : {}),
    });
    return result.status === "ok"
      ? { status: "ok", reviewed: result.reviewed }
      : { status: "skipped", reviewed: 0 };
  } catch (error) {
    log.warn(`directed reviews after history scan failed: ${String(error)}`);
    return { status: "skipped", reviewed: 0 };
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
