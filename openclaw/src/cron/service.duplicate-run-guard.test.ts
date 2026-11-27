// Regression: a recurring job must not run twice for one scheduled slot.
//
// Live incident 2026-09-27: the same job ran twice 18-40s apart and the second
// run delivered a second identical briefing to DingTalk. Root cause: forced /
// manual runs use the `preserve` schedule mode, which deliberately leaves
// nextRunAtMs untouched — by definition an already past-due timestamp. The
// "slot already consumed" guard in isRunnableJob was gated on the
// startup-catchup flag, so a plain timer tick saw that same past-due slot again
// and fired it a second time.
import { describe, expect, it } from "vitest";
import { createMockCronStateForJobs } from "./service.test-harness.js";
import { isRunnableJob } from "./service/timer-runnable.js";
import type { CronJob } from "./types.js";

function createCronJob(now: number, overrides: Partial<CronJob> = {}): CronJob {
  const { state, ...jobOverrides } = overrides;
  return {
    id: "test-job",
    name: "test job",
    enabled: true,
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
    payload: { kind: "systemEvent", text: "test" },
    sessionTarget: "isolated",
    wakeMode: "now",
    createdAtMs: now - 3600_000,
    updatedAtMs: now - 3600_000,
    ...jobOverrides,
    state: state ? { ...state } : {},
  };
}

// Mirrors a plain timer tick: collectRunnableJobs() without the startup-catchup
// flag. This is the path that fired the duplicate run.
const plainTimerTick = (job: CronJob, nowMs: number) =>
  isRunnableJob({ state: createMockCronStateForJobs({ jobs: [job], nowMs }), job, nowMs });

describe("recurring job does not re-run a slot it already consumed", () => {
  it("does not re-run a past-due slot that a preserve-mode run already consumed", () => {
    const now = Date.now();
    // A forced/manual run used `preserve`: the scheduled slot stayed at 09:00
    // while the run itself happened 4 minutes later.
    const slot = now - 4 * 60_000;
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: slot,
        lastRunAtMs: now - 30_000,
        lastRunStatus: "ok",
      },
    });

    expect(plainTimerTick(job, now)).toBe(false);
  });

  it("still replays a genuinely missed slot that no run has consumed", () => {
    const now = Date.now();
    // Engine was down: the slot came due an hour ago, the last run predates it.
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now - 3600_000,
        lastRunAtMs: now - 3 * 3600_000,
        lastRunStatus: "ok",
      },
    });

    expect(plainTimerTick(job, now)).toBe(true);
  });

  it("does not treat a failed run as having consumed the slot", () => {
    const now = Date.now();
    const failedJob = (extra: Partial<CronJob["state"]> = {}) =>
      createCronJob(now, {
        state: {
          nextRunAtMs: now - 4 * 60_000,
          lastRunAtMs: now - 5_000,
          lastRunStatus: "error",
          ...extra,
        },
      });

    // A failed run never consumes its slot: retries and scheduled occurrences
    // are independent timelines, so a due natural slot stays runnable no
    // matter how much error backoff is pending.
    expect(plainTimerTick(failedJob({ consecutiveErrors: 1 }), now)).toBe(true);
    // ...and it keeps firing for as long as the slot is due.
    expect(plainTimerTick(failedJob({ consecutiveErrors: 1 }), now + 7 * 24 * 3600_000)).toBe(true);
  });

  it("does not fire before the slot is due", () => {
    const now = Date.now();
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now + 3600_000,
        lastRunAtMs: now - 3600_000,
        lastRunStatus: "ok",
      },
    });

    expect(plainTimerTick(job, now)).toBe(false);
  });

  it("keeps the startup-catchup path working for a newer slot", () => {
    const now = Date.now();
    // lastRunAtMs sits before the due slot, so catch-up must still replay it.
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now - 60_000,
        lastRunAtMs: now - 120_000,
        lastRunStatus: "ok",
      },
    });

    expect(
      isRunnableJob({
        state: createMockCronStateForJobs({ jobs: [job], nowMs: now }),
        job,
        nowMs: now,
        allowCronMissedRunByLastRun: true,
      }),
    ).toBe(true);
  });
});

// Regression: an ok run that started before its natural slot and was still
// executing when the slot came due has consumed that occurrence.
//
// Live incident 2026-11-13 (job cdfeca07, "销售业绩表每周自动同步（周五17:30）"):
// a startup catch-up started the Friday 17:30 run at 17:28:02; the 29.4-minute
// ok run ended at 17:57:29 with nextRunAtMs left on the (now past-due) 17:30
// slot. The slot-consumed check keyed on the run *start* timestamp only, so
// 17:28 < 17:30 read as "unconsumed" and the timer re-fired the job three
// seconds after the run ended — the user saw the same task run back to back.
describe("a run that spans its natural slot consumed that slot", () => {
  // Job shape from the incident: Friday 17:30 schedule, run started 17:28,
  // lasted 29.4 minutes, nextRunAtMs still parked on the 17:30 slot.
  const spannedOkJob = (now: number) => {
    const slot = now - 2 * 60_000; // 17:30, now is "17:59"
    const runStart = slot - 2 * 60_000; // 17:28
    return createCronJob(now, {
      state: {
        nextRunAtMs: slot,
        lastRunAtMs: runStart,
        lastDurationMs: 29 * 60_000 + 24_000, // 17:28 -> 17:57
        lastRunStatus: "ok",
      },
    });
  };

  it("does not re-fire a past-due slot covered by the last ok run's window", () => {
    const now = Date.now();
    expect(plainTimerTick(spannedOkJob(now), now)).toBe(false);
  });

  it("does not re-fire the covered slot from the restart catch-up path either", () => {
    const now = Date.now();
    const job = spannedOkJob(now);
    expect(
      isRunnableJob({
        state: createMockCronStateForJobs({ jobs: [job], nowMs: now }),
        job,
        nowMs: now,
        allowCronMissedRunByLastRun: true,
      }),
    ).toBe(false);
  });

  it("still re-fires the slot when the failed run's window covered it", () => {
    const now = Date.now();
    const slot = now - 2 * 60_000;
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: slot,
        lastRunAtMs: slot - 2 * 60_000,
        lastDurationMs: 29 * 60_000,
        lastRunStatus: "error",
        consecutiveErrors: 1,
      },
    });

    // A failed run never consumes its slot, even when its execution window
    // covered the slot: the occurrence was not successfully served.
    expect(plainTimerTick(job, now)).toBe(true);
  });

  it("treats a skipped run's window as consuming the covered slot", () => {
    const now = Date.now();
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now - 2 * 60_000,
        lastRunAtMs: now - 4 * 60_000,
        lastDurationMs: 29 * 60_000,
        lastRunStatus: "skipped",
      },
    });

    expect(plainTimerTick(job, now)).toBe(false);
  });

  it("falls back to the run-start comparison when duration is unrecorded", () => {
    const now = Date.now();
    // Legacy state without lastDurationMs: no window is known, so the strict
    // run-start comparison applies and the slot stays unconsumed.
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now - 2 * 60_000,
        lastRunAtMs: now - 4 * 60_000,
        lastRunStatus: "ok",
      },
    });

    expect(plainTimerTick(job, now)).toBe(true);
  });

  it("still replays a slot that fell after the last run ended", () => {
    const now = Date.now();
    // The slot came due after the run finished: a genuinely missed occurrence.
    const job = createCronJob(now, {
      state: {
        nextRunAtMs: now - 60_000,
        lastRunAtMs: now - 30 * 60_000,
        lastDurationMs: 5 * 60_000,
        lastRunStatus: "ok",
      },
    });

    expect(plainTimerTick(job, now)).toBe(true);
  });
});