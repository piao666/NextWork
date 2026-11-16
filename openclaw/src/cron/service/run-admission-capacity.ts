import { DEFAULT_CRON_MAX_CONCURRENT_RUNS } from "../../config/cron-limits.js";
import type { CronDelivery, CronJob } from "../types.js";
import type { CronServiceState } from "./state.js";

export function resolveRunConcurrency(): number {
  return DEFAULT_CRON_MAX_CONCURRENT_RUNS;
}

/**
 * Resolves the IM delivery target a cron run serializes on, or null when the
 * job's output does not land in one conversation (none/webhook delivery, or an
 * announce job still missing its channel/to pair).
 *
 * 2026-11-13 queueing requirement: two jobs announcing into the SAME IM
 * conversation must not execute concurrently. Their runs each rewrite the same
 * local mirror session, and overlapping `[Reconcile] full replace` passes
 * delete each other's rows — the user's earlier-run outputs (records, file
 * cards) vanish when the later job's reconciliation lands. The admission layer
 * below serializes runs per this key; different keys stay parallel.
 *
 * Keying on the resolved conversation identity (channel + to + threadId +
 * accountId), NOT on the job: "same IM bot" is a property of where the output
 * lands, and job identity would let two jobs targeting one bot interleave.
 */
export function resolveCronDeliveryTargetKey(
  job: Pick<CronJob, "delivery">,
): string | null {
  const delivery = job.delivery as CronDelivery | undefined;
  if (!delivery || delivery.mode !== "announce") {
    return null;
  }
  const channel = typeof delivery.channel === "string" ? delivery.channel : "";
  const to = typeof delivery.to === "string" ? delivery.to : "";
  if (!channel || !to) {
    return null;
  }
  return `announce\x1f${channel}\x1f${to}\x1f${String(delivery.threadId ?? "")}\x1f${String(
    delivery.accountId ?? "",
  )}`;
}

function acquireCronRunSlot(state: CronServiceState, targetKey: string | null): () => void {
  state.runAdmission.active += 1;
  if (targetKey !== null) {
    const count = state.runAdmission.activeByTarget.get(targetKey) ?? 0;
    state.runAdmission.activeByTarget.set(targetKey, count + 1);
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    state.runAdmission.active -= 1;
    if (targetKey !== null) {
      const count = state.runAdmission.activeByTarget.get(targetKey);
      if (count === undefined) {
        // Defensive: a misbalanced release must not wedge the queue forever.
      } else if (count <= 1) {
        state.runAdmission.activeByTarget.delete(targetKey);
      } else {
        state.runAdmission.activeByTarget.set(targetKey, count - 1);
      }
    }
    dispatchWaiters(state);
  };
}

function isCronAdmissionTargetBusy(state: CronServiceState, targetKey: string | null): boolean {
  if (targetKey === null) {
    return false;
  }
  return (state.runAdmission.activeByTarget.get(targetKey) ?? 0) > 0;
}

function dispatchWaiters(state: CronServiceState): void {
  const admission = state.runAdmission;
  if (state.stopped) {
    cancelCronRunAdmissionWaiters(state);
    return;
  }
  const maxConcurrentRuns = resolveRunConcurrency();
  // Wake the first waiter whose target is free; a busy-target waiter keeps its
  // queue position and is retried on the slot release that frees its target.
  for (let index = 0; index < admission.waiters.length && admission.active < maxConcurrentRuns;) {
    const waiter = admission.waiters[index]!;
    if (isCronAdmissionTargetBusy(state, waiter.targetKey)) {
      index += 1;
      continue;
    }
    admission.waiters.splice(index, 1);
    waiter.resolve(acquireCronRunSlot(state, waiter.targetKey));
  }
  if (admission.active < maxConcurrentRuns) {
    // Fire the capacity wake when no remaining waiter is blocked by global
    // capacity — including when only target-blocked waiters remain (they wake
    // via slot release, and the listener lets timer-owned unadmitted work
    // retry instead of waiting for the minute safety recheck).
    const allWaitersTargetBlocked = admission.waiters.every(
      (waiter) => waiter.targetKey !== null && isCronAdmissionTargetBusy(state, waiter.targetKey),
    );
    if (allWaitersTargetBlocked) {
      const listener = admission.capacityListener;
      admission.capacityListener = null;
      if (listener) {
        queueMicrotask(listener);
      }
    }
  }
}

/**
 * Acquire only the slots currently available to scheduled work. Unlike the
 * waiter-based path used by direct runs, this never retains a timer batch while
 * the pool is saturated.
 *
 * Takes one target key per requested slot and returns a same-length array where
 * `null` marks a request denied for delivery-target serialization: that job
 * stays unreserved and is retried by the capacity wake once the occupying run
 * for its target finishes.
 */
export function tryAcquireCronRunSlots(
  state: CronServiceState,
  targetKeys: ReadonlyArray<string | null>,
): Array<(() => void) | null> {
  if (state.stopped || targetKeys.length <= 0 || state.runAdmission.waiters.length > 0) {
    return targetKeys.map(() => null);
  }
  let available = Math.max(0, resolveRunConcurrency() - state.runAdmission.active);
  return targetKeys.map((targetKey) => {
    if (available <= 0 || isCronAdmissionTargetBusy(state, targetKey)) {
      return null;
    }
    available -= 1;
    return acquireCronRunSlot(state, targetKey);
  });
}

/** Keep the first wake-up until capacity release consumes or cancellation clears it. */
export function setCronRunCapacityListener(state: CronServiceState, listener: () => void): void {
  state.runAdmission.capacityListener ??= listener;
}

async function acquireCronRunAdmission(
  state: CronServiceState,
  targetKey: string | null,
): Promise<(() => void) | null> {
  const admission = state.runAdmission;
  if (state.stopped) {
    return null;
  }
  if (
    admission.waiters.length === 0 &&
    admission.active < resolveRunConcurrency() &&
    !isCronAdmissionTargetBusy(state, targetKey)
  ) {
    return acquireCronRunSlot(state, targetKey);
  }
  return await new Promise<(() => void) | null>((resolve) => {
    admission.waiters.push({ targetKey, resolve });
  });
}

/** Wake queued work on stop so each caller can release its durable reservation. */
export function cancelCronRunAdmissionWaiters(state: CronServiceState): void {
  state.runAdmission.capacityListener = null;
  const waiters = state.runAdmission.waiters.splice(0);
  for (const waiter of waiters) {
    waiter.resolve(null);
  }
}

/** Apply one service-level cap to every cron execution source. Queue waiters
 *  keep their job reservation, then recheck scheduler state before execution.
 *  Runs serializing on the same delivery target wait behind the occupying run
 *  (see resolveCronDeliveryTargetKey). `targetKey` is only consulted when
 *  `acquiredRelease` is absent — a pre-acquired slot already carries its target.
 */
export async function runWithCronAdmission<T>(
  state: CronServiceState,
  execute: () => Promise<T>,
  acquiredRelease?: () => void,
  targetKey?: string | null,
): Promise<{ kind: "admitted"; value: T } | { kind: "stopped" }> {
  const release = acquiredRelease ?? (await acquireCronRunAdmission(state, targetKey ?? null));
  if (!release) {
    return { kind: "stopped" };
  }
  try {
    return { kind: "admitted", value: await execute() };
  } finally {
    release();
  }
}
