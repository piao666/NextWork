// Computes task retention windows and pruning eligibility for registry cleanup.
import type { TaskRecord, TaskStatus } from "./task-registry.types.js";

/** Default retention for terminal task records before maintenance prunes them. */
const DEFAULT_TASK_RETENTION_MS = 7 * 24 * 60 * 60_000;
const LOST_TASK_RETENTION_MS = 24 * 60 * 60_000;

/**
 * [S4/P-02] Configurable retention override (in ms). Set from CronConfig
 * `runRetentionDays` by the task registry maintenance initializer. When set,
 * this replaces DEFAULT_TASK_RETENTION_MS for non-lost rows; 0 disables
 * pruning. `null` = not configured, keep the 7-day default.
 */
let configuredRetentionMs: number | null = null;

/** [S4/P-02] Called by the maintenance initializer when cron config is available. */
export function setTaskRetentionOverride(params: {
  runRetentionDays?: number;
}): void {
  if (typeof params.runRetentionDays !== "number" || params.runRetentionDays < 0) {
    configuredRetentionMs = null;
    return;
  }
  configuredRetentionMs = params.runRetentionDays * 24 * 60 * 60_000;
}

function resolveTaskRetentionMs(status: TaskStatus): number {
  if (status === "lost") return LOST_TASK_RETENTION_MS;
  if (configuredRetentionMs !== null) return configuredRetentionMs;
  return DEFAULT_TASK_RETENTION_MS;
}

export function resolveTaskCleanupAfter(
  task: Pick<TaskRecord, "status" | "endedAt" | "lastEventAt" | "createdAt">,
): number {
  const terminalAt = task.endedAt ?? task.lastEventAt ?? task.createdAt;
  return terminalAt + resolveTaskRetentionMs(task.status);
}

export function resolveEffectiveTaskCleanupAfter(
  task: Pick<TaskRecord, "status" | "endedAt" | "lastEventAt" | "createdAt" | "cleanupAfter">,
): number {
  const statusCleanupAfter = resolveTaskCleanupAfter(task);
  if (typeof task.cleanupAfter !== "number") {
    return statusCleanupAfter;
  }
  return task.status === "lost"
    ? Math.min(task.cleanupAfter, statusCleanupAfter)
    : task.cleanupAfter;
}
