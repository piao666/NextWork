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