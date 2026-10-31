/**
 * Canonical projection from the skill workshop history-scan interval to
 * system-owned cron jobs. Unlike the weekly collection review, this interval is
 * user-configurable, so the schedule is re-derived from config on every converge.
 */
import { listAgentIds, resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import { canonicalizePath } from "../agents/utils/paths.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveHeartbeatSchedulerSeed } from "../infra/heartbeat-runner.js";
import { resolveHeartbeatPhaseMs } from "../infra/heartbeat-schedule.js";
import { resolveSkillWorkshopConfig } from "../skills/workshop/config.js";
import type { CronJob, CronJobCreate } from "./types.js";

export const SKILL_HISTORY_SCAN_DECLARATION_PREFIX = "skill-history-scan:";
const MS_PER_DAY = 24 * 60 * 60_000;

export function skillHistoryScanMonitorAgentId(job: CronJob): string | undefined {
  const key = job.declarationKey;
  if (
    !key?.startsWith(SKILL_HISTORY_SCAN_DECLARATION_PREFIX) ||
    job.payload.kind !== "skillHistoryScan"
  ) {
    return undefined;
  }
  return key.slice(SKILL_HISTORY_SCAN_DECLARATION_PREFIX.length) || undefined;
}

export function resolveSkillHistoryScanMonitorSpecs(
  cfg: OpenClawConfig,
  options: { schedulerSeed?: string } = {},
): Array<{ agentId: string; input: CronJobCreate }> {
  const intervalDays = resolveSkillWorkshopConfig(cfg).autonomous.historyScanIntervalDays;
  // Only exactly 0 means disabled. Sub-day intervals are legitimate: the client
  // exposes 3/5/10-minute test intervals (~0.002-0.007 days), so a `< 1` test here
  // would drop every one of them and then converge the job away.
  // Emit no jobs at all rather than a disabled job with a zero interval: "every"
  // schedules reject everyMs < 1, and dropping the spec lets the reconciler remove
  // any previously converged row (interval turned off or config key removed)
  // instead of leaving a stale one behind.
  if (intervalDays <= 0) {
    return [];
  }

  const workspaceAgents = new Map<string, string[]>();
  for (const agentId of listAgentIds(cfg)) {
    const workspaceDir = canonicalizePath(resolveAgentWorkspaceDir(cfg, agentId));
    const agentIds = workspaceAgents.get(workspaceDir) ?? [];
    agentIds.push(agentId);
    workspaceAgents.set(workspaceDir, agentIds);
  }

  const schedulerSeed = resolveHeartbeatSchedulerSeed(options.schedulerSeed);
  // Math.round, not truncation: 3/5/10-minute intervals are stored as fractional
  // days and land on non-integral ms (3 min = 0.0020833… × 86_400_000 = 179_999.99…).
  // Floored, that becomes 179_999 ms and the job drifts a millisecond early every
  // cycle; the schedule validators also require a safe integer. Round keeps minute
  // presets exact and is a no-op for whole-day intervals.
  const everyMs = Math.max(1, Math.round(intervalDays * MS_PER_DAY));
  return [...workspaceAgents.values()].flatMap((agentIds) => {
    const agentId = agentIds[0];
    if (!agentId) {
      return [];
    }
    return [
      {
        agentId,
        input: {
          declarationKey: `${SKILL_HISTORY_SCAN_DECLARATION_PREFIX}${agentId}`,
          name: `skill-history-scan-${agentId}`,
          displayName: `Skill history scan (${agentId})`,
          agentId,
          enabled: true,
          schedule: {
            kind: "every",
            everyMs,
            anchorMs: resolveHeartbeatPhaseMs({
              schedulerSeed,
              agentId,
              intervalMs: everyMs,
            }),
          },
          payload: { kind: "skillHistoryScan" },
          // Main is the only valid target for a no-turn system-owned payload; the timer invokes the runner directly.
          sessionTarget: "main",
          wakeMode: "next-heartbeat",
        },
      },
    ];
  });
}