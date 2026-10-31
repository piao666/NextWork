/**
 * Cron entry point for the autonomous skill history scan: resolves the scan
 * direction from durable state, then delegates to the shared history-scan core.
 */
import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import { runSkillHistoryScan } from "./history-scan.js";
import {
  historyScanStateKey,
  historyScanStore,
  isStoredHistoryScanState,
  type SkillHistoryScanDirection,
} from "./history-scan-state.js";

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
    return { status: "ok", summary: "skill history scan completed" };
  } catch (error) {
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