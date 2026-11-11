import { parseAbsoluteTimeMs } from "../parse.js";
import type { CronJob } from "../types.js";
import {
  computeJobPreviousRunAtOrBeforeMs,
  hasActiveCronRun,
  hasScheduledNextRunAtMs,
  isJobEnabled,
  resolveJobLastRunStatus,
} from "./jobs-scheduling.js";
import type { CronServiceState } from "./state.js";
import { isScheduledTerminalOneShotRetry } from "./timer-trigger.js";

/**
 * Reports whether a cron job's last completed run is older than its previous
 * effective slot, which is how restart catch-up detects a missed run once
 * nextRunAtMs has already advanced past it.
 */
export function hasMissedCronSlotSinceLastRun(job: CronJob, nowMs: number): boolean {
  const lastRunAtMs = job.state.lastRunAtMs;
  // Only replay a "missed slot" when there is concrete run history.
  if (typeof lastRunAtMs !== "number" || !Number.isFinite(lastRunAtMs)) {
    return false;
  }
  let previousRunAtMs: number | undefined;
  try {
    previousRunAtMs = computeJobPreviousRunAtOrBeforeMs(job, nowMs);
  } catch {
    return false;
  }
  if (
    typeof previousRunAtMs !== "number" ||
    !Number.isFinite(previousRunAtMs) ||
    previousRunAtMs <= lastRunAtMs
  ) {
    return false;
  }
  // Slots computed from freshly edited scheduling inputs never existed before
  // those inputs took effect, so they are not missed runs. lastRunAtMs belongs
  // to the retired schedule and would otherwise stay stale forever (#91944).
  const activatedAtMs = job.state.scheduleActivatedAtMs;
  if (typeof activatedAtMs !== "number" || !Number.isFinite(activatedAtMs)) {
    return true;
  }
  return previousRunAtMs > activatedAtMs;
}

export function isRunnableJob(params: {
  state: CronServiceState;
  job: CronJob;
  nowMs: number;
  skipJobIds?: ReadonlySet<string>;
  skipAtIfAlreadyRan?: boolean;
  allowCronMissedRunByLastRun?: boolean;
}): boolean {
  const { job, nowMs } = params;
  if (!job.state) {
    job.state = {};
  }
  if (!isJobEnabled(job)) {
    return false;
  }
  if (params.skipJobIds?.has(job.id)) {
    return false;
  }
  if (hasActiveCronRun(job)) {
    return false;
  }
  const next = job.state.nextRunAtMs;
  // A recorded startup deferral also owns the missed-slot path across restarts.
  // Keep their dominant no-due path ahead of run-history normalization.
  if (
    hasScheduledNextRunAtMs(next) &&
    nowMs < next &&
    (!params.allowCronMissedRunByLastRun || job.state.startupCatchupAtMs === next)
  ) {
    return false;
  }
  const lastRunStatus = resolveJobLastRunStatus(job);
  if (params.skipAtIfAlreadyRan && job.schedule.kind === "at" && lastRunStatus) {
    // The recovery owner recorded pending work after checking the exact task
    // identity. Its scheduled slot remains due even when the old run started later.
    if (hasScheduledNextRunAtMs(next) && job.state.startupCatchupAtMs === next) {
      return nowMs >= next;
    }
    const lastRun = job.state.lastRunAtMs;
    const nextRun = job.state.nextRunAtMs;
    // Terminal history belongs to the old occurrence. A matching newer
    // one-shot still owns its scheduled catch-up after a restart.
    if (
      typeof lastRun === "number" &&
      typeof nextRun === "number" &&
      nextRun > lastRun &&
      parseAbsoluteTimeMs(job.schedule.at) === nextRun
    ) {
      return nowMs >= nextRun;
    }
    // Other terminal one-shots stay consumed unless their owner explicitly
    // scheduled a failed/skipped retry (#24355, #91775).
    if (isScheduledTerminalOneShotRetry(job, lastRunStatus, lastRun, nextRun)) {
      return typeof nextRun === "number" && nowMs >= nextRun;
    }
    return false;
  }
  // No error-backoff gate here. Retries and scheduled occurrences are
  // independent timelines and `nextRunAtMs` already holds whichever fires
  // first, so a due natural slot must stay runnable even while a retry
  // backoff window is still open (a 10-minute job would otherwise starve for
  // the whole 41-minute retry chain). The retry side needs no gate either: its
  // timestamp is always run-end plus backoff, so it can never fire early.
  if (hasScheduledNextRunAtMs(next) && nowMs >= next) {
    const lastRunAtMs = job.state.lastRunAtMs;
    // A slot at or before the last run start was already consumed by that run.
    // Re-firing it would deliver the same occurrence twice (live duplicate
    // delivery 2026-09-27); the retry for a failed run is expressed by a newer
    // `nextRunAtMs`, not by replaying this stale timestamp. Startup also loads
    // persisted state before maintenance recompute, so it can only replay a
    // *newer* slot that came due by restart time. A failed run never consumes
    // its slot: if the retry timestamp is lost, the natural slot must still be
    // able to fire rather than leaving the job parked forever.
    const alreadyCompletedDueSlot =
      (lastRunStatus === "ok" || lastRunStatus === "skipped") &&
      typeof lastRunAtMs === "number" &&
      Number.isFinite(lastRunAtMs) &&
      lastRunAtMs >= next;
    if (!alreadyCompletedDueSlot) {
      return true;
    }
    if (!params.allowCronMissedRunByLastRun || job.schedule.kind !== "cron") {
      return false;
    }
    let latestRunAtMs: number | undefined;
    try {
      latestRunAtMs = computeJobPreviousRunAtOrBeforeMs(job, nowMs);
    } catch {
      return false;
    }
    return typeof latestRunAtMs === "number" && latestRunAtMs > lastRunAtMs;
  }
  if (!params.allowCronMissedRunByLastRun || job.schedule.kind !== "cron") {
    return false;
  }
  return hasMissedCronSlotSinceLastRun(job, nowMs);
}

export function collectRunnableJobs(
  state: CronServiceState,
  nowMs: number,
  opts?: {
    skipJobIds?: ReadonlySet<string>;
    skipAtIfAlreadyRan?: boolean;
    allowCronMissedRunByLastRun?: boolean;
  },
): CronJob[] {
  if (!state.store) {
    return [];
  }
  return state.store.jobs.filter((job) =>
    isRunnableJob({
      state,
      job,
      nowMs,
      skipJobIds: opts?.skipJobIds,
      skipAtIfAlreadyRan: opts?.skipAtIfAlreadyRan,
      allowCronMissedRunByLastRun: opts?.allowCronMissedRunByLastRun,
    }),
  );
}
