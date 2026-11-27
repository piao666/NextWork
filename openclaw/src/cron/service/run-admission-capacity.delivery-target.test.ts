// Delivery-target serialization (2026-11-13): cron runs announcing into the
// SAME IM conversation must not execute concurrently — their overlapping
// mirror-session reconciliations delete each other's rows, so the earlier
// run's outputs (records, file cards) vanish when the later run's full-replace
// pass lands. The admission layer serializes runs per delivery target key;
// different targets stay parallel.
import { describe, expect, it } from "vitest";
import type { CronJob } from "../types.js";
import { createMockCronStateForJobs } from "../service.test-harness.js";
import {
  cancelCronRunAdmissionWaiters,
  describeCronDeliveryQueueAhead,
  resolveCronDeliveryTargetKey,
  runWithCronAdmission,
  setCronRunCapacityListener,
  tryAcquireCronRunSlots,
} from "./run-admission.js";

function createJob(delivery: CronJob["delivery"]): Pick<CronJob, "delivery"> {
  return { delivery };
}

const announce = (channel: string, to: string) =>
  ({ mode: "announce", channel, to }) as CronJob["delivery"];

describe("resolveCronDeliveryTargetKey", () => {
  it("keys announce jobs on the resolved conversation identity", () => {
    const key = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    expect(typeof key).toBe("string");
    expect(key).toContain("dingtalk");
    expect(key).toContain("u1");
  });

  it("distinguishes conversations that differ only in thread or account", () => {
    const base = { mode: "announce", channel: "dingtalk", to: "u1" };
    expect(
      resolveCronDeliveryTargetKey(
        createJob({ ...base, threadId: "t1" } as CronJob["delivery"]),
      ),
    ).not.toBe(resolveCronDeliveryTargetKey(createJob({ ...base } as CronJob["delivery"])));
    expect(
      resolveCronDeliveryTargetKey(
        createJob({ ...base, accountId: "a1" } as CronJob["delivery"]),
      ),
    ).not.toBe(resolveCronDeliveryTargetKey(createJob({ ...base } as CronJob["delivery"])));
    expect(resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")))).toBe(
      resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1"))),
    );
  });

  it("returns null for non-IM or incomplete delivery configs", () => {
    expect(resolveCronDeliveryTargetKey(createJob(undefined))).toBe(null);
    expect(resolveCronDeliveryTargetKey(createJob({ mode: "none" } as CronJob["delivery"]))).toBe(
      null,
    );
    // An announce job still missing its channel/to pair cannot be keyed.
    expect(resolveCronDeliveryTargetKey(createJob({ mode: "announce" } as CronJob["delivery"]))).toBe(
      null,
    );
    expect(
      resolveCronDeliveryTargetKey(createJob({ mode: "announce", channel: "dingtalk" } as CronJob[
        "delivery"
      ])),
    ).toBe(null);
  });
});

describe("delivery-target slot admission", () => {
  it("denies a slot to a second job announcing into the same conversation", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    const [first, second] = tryAcquireCronRunSlots(state, [
      { id: "job-a", targetKey: key },
      { id: "job-b", targetKey: key },
    ]);
    expect(first).not.toBe(null);
    expect(second).toBe(null);
    first!();
    // The slot release frees the target for a retry.
    const [retry] = tryAcquireCronRunSlots(state, [{ id: "job-b", targetKey: key }]);
    expect(retry).not.toBe(null);
    retry!();
  });

  it("keeps different conversations and non-IM jobs parallel", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const keyA = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    const keyB = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u2")));
    const [a, b, none] = tryAcquireCronRunSlots(state, [
      { id: "job-a", targetKey: keyA },
      { id: "job-b", targetKey: keyB },
      { id: "job-none", targetKey: null },
    ]);
    expect(a).not.toBe(null);
    expect(b).not.toBe(null);
    expect(none).not.toBe(null);
    a!();
    b!();
    none!();
  });

  it("a busy target does not block the null (non-IM) lane", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    const [occupier] = tryAcquireCronRunSlots(state, [{ id: "job-a", targetKey: key }]);
    expect(occupier).not.toBe(null);
    const [blocked, unblocked] = tryAcquireCronRunSlots(state, [
      { id: "job-b", targetKey: key },
      { id: "job-none", targetKey: null },
    ]);
    expect(blocked).toBe(null);
    expect(unblocked).not.toBe(null);
    unblocked!();
    occupier!();
  });
});

describe("runWithCronAdmission delivery-target serialization", () => {
  it("serializes manual-path runs announcing into one conversation", async () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let secondStarted = false;

    const first = runWithCronAdmission(
      state,
      async () => {
        await firstGate;
        return "first";
      },
      undefined,
      "job-a",
      key,
    );
    // Same target: must wait behind the occupying run.
    const second = runWithCronAdmission(
      state,
      async () => {
        secondStarted = true;
        return "second";
      },
      undefined,
      "job-b",
      key,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(secondStarted).toBe(false);

    releaseFirst();
    expect(await first).toEqual({ kind: "admitted", value: "first" });
    expect(await second).toEqual({ kind: "admitted", value: "second" });
    expect(secondStarted).toBe(true);
  });

  it("runs different conversations concurrently while capacity allows", async () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const keyA = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    const keyB = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u2")));

    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let bStarted = false;

    const a = runWithCronAdmission(
      state,
      async () => {
        await gateA;
        return "a";
      },
      undefined,
      "job-a",
      keyA,
    );
    const b = runWithCronAdmission(
      state,
      async () => {
        bStarted = true;
        return "b";
      },
      undefined,
      "job-b",
      keyB,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(bStarted).toBe(true);
    releaseA();
    expect(await a).toEqual({ kind: "admitted", value: "a" });
    expect(await b).toEqual({ kind: "admitted", value: "b" });
  });

  it("fires the capacity wake when only target-blocked waiters remain", async () => {
    const state = createMockCronStateForJobs({ jobs: [] });

    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const a = runWithCronAdmission(
      state,
      async () => {
        await gateA;
        return "a";
      },
      undefined,
      "job-a",
      resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1"))),
    );
    // B waits behind A's target; the listener lets timer-owned unadmitted work
    // retry instead of waiting for the minute safety recheck.
    const wake = new Promise<void>((resolve) => {
      setCronRunCapacityListener(state, resolve);
    });
    const b = runWithCronAdmission(
      state,
      async () => "b",
      undefined,
      "job-b",
      resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1"))),
    );
    await Promise.resolve();
    await Promise.resolve();
    releaseA();
    await wake;
    expect(await a).toEqual({ kind: "admitted", value: "a" });
    expect(await b).toEqual({ kind: "admitted", value: "b" });
  });

  it("stop cancels queued waiters without executing them", async () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const keyA = resolveCronDeliveryTargetKey(createJob(announce("dingtalk", "u1")));
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const a = runWithCronAdmission(
      state,
      async () => {
        await gateA;
        return "a";
      },
      undefined,
      "job-a",
      keyA,
    );
    let queuedExecuted = false;
    const b = runWithCronAdmission(
      state,
      async () => {
        queuedExecuted = true;
        return "b";
      },
      undefined,
      "job-b",
      keyA,
    );
    await Promise.resolve();
    await Promise.resolve();
    state.stopped = true;
    cancelCronRunAdmissionWaiters(state);
    expect(await b).toEqual({ kind: "stopped" });
    expect(queuedExecuted).toBe(false);
    releaseA();
    expect(await a).toEqual({ kind: "admitted", value: "a" });
  });
});

describe("describeCronDeliveryQueueAhead", () => {
  const queuedJob = {
    id: "job-b",
    enabled: true,
    delivery: announce("dingtalk", "u1"),
    state: { nextRunAtMs: Date.now() - 1_000 },
  } as unknown as CronJob;

  it("reports the queued position for a due job whose target is occupied", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(queuedJob);
    const [slot] = tryAcquireCronRunSlots(state, [{ id: "job-a", targetKey: key }]);
    expect(slot).not.toBe(null);
    // job-b is due and its target is occupied by job-a: one run ahead.
    expect(describeCronDeliveryQueueAhead(state, queuedJob)).toBe(1);
    slot!();
    // Released: nobody occupies the target, so no queue position.
    expect(describeCronDeliveryQueueAhead(state, queuedJob)).toBe(null);
  });

  it("returns null when the job itself occupies the target", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(queuedJob);
    const [slot] = tryAcquireCronRunSlots(state, [{ id: "job-b", targetKey: key }]);
    expect(slot).not.toBe(null);
    expect(describeCronDeliveryQueueAhead(state, queuedJob)).toBe(null);
    slot!();
  });

  it("returns null for a job whose slot is still in the future", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    const key = resolveCronDeliveryTargetKey(queuedJob);
    const [slot] = tryAcquireCronRunSlots(state, [{ id: "job-a", targetKey: key }]);
    expect(slot).not.toBe(null);
    const futureJob = {
      ...queuedJob,
      state: { nextRunAtMs: Date.now() + 60_000 },
    } as unknown as CronJob;
    expect(describeCronDeliveryQueueAhead(state, futureJob)).toBe(null);
    slot!();
  });

  it("returns null for disabled or non-IM jobs", () => {
    const state = createMockCronStateForJobs({ jobs: [] });
    expect(describeCronDeliveryQueueAhead(state, { ...queuedJob, enabled: false })).toBe(null);
    expect(
      describeCronDeliveryQueueAhead(state, {
        ...queuedJob,
        delivery: { mode: "none" },
      }),
    ).toBe(null);
  });
});
