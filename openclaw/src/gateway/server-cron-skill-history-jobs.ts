// Converges the system-owned skill history scan jobs at startup and reload.
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  resolveSkillHistoryScanMonitorSpecs,
  skillHistoryScanMonitorAgentId,
} from "../cron/skill-history-scan-monitor.js";
import type { CronJob } from "../cron/types.js";
import type { GatewayCronServiceContract } from "./server-cron-contract.js";

type SkillHistoryScanJobCron = Pick<GatewayCronServiceContract, "add" | "list" | "remove">;

export async function reconcileSkillHistoryScanJobs(params: {
  cron: SkillHistoryScanJobCron;
  cfg: OpenClawConfig;
  logger: { warn: (obj: unknown, msg?: string) => void };
  commitGuard?: () => void;
}): Promise<{ ok: boolean }> {
  let ok = true;
  let jobs: CronJob[];
  try {
    jobs = await params.cron.list({ includeDisabled: true });
  } catch (error) {
    params.logger.warn({ err: String(error) }, "cron-skill-history-scan: monitor inventory failed");
    return { ok: false };
  }
  params.commitGuard?.();

  const specs = resolveSkillHistoryScanMonitorSpecs(params.cfg);
  const desired = new Set(specs.map((spec) => spec.agentId));
  for (const spec of specs) {
    try {
      await params.cron.add(spec.input, {
        enabledExplicit: true,
        systemOwned: true,
        matchesExisting: (job) => skillHistoryScanMonitorAgentId(job) !== undefined,
        ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
      });
    } catch (error) {
      params.commitGuard?.();
      ok = false;
      params.logger.warn(
        { agentId: spec.agentId, err: String(error) },
        "cron-skill-history-scan: monitor convergence failed",
      );
    }
  }

  // A disabled or removed interval yields no specs, so any row left from a
  // previous interval converges away here.
  for (const job of jobs) {
    const agentId = skillHistoryScanMonitorAgentId(job);
    if (!agentId || desired.has(agentId)) {
      continue;
    }
    try {
      await params.cron.remove(job.id, {
        systemOwned: true,
        ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
      });
    } catch (error) {
      params.commitGuard?.();
      ok = false;
      params.logger.warn(
        { agentId, err: String(error) },
        "cron-skill-history-scan: stale monitor cleanup failed",
      );
    }
  }
  return { ok };
}