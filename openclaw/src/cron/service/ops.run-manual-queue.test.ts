// 2026-11-19 产品第 3 条：用户触发的手动 run 遇到同一 job 在飞轮 → 排队等它
// 结束后执行（旧行为：直接拒绝 already-running + 落 skipped 终态）。
// 配套第 2 条：在飞手动轮的执行窗口盖住已到期的自动 slot 时，运行历史补一条
// skipped 说明（不发 cron 事件 —— 对话流不许出现「任务发起」）。
import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  createDueIsolatedJob,
  noopLogger,
  setupCronRegressionFixtures,
} from "../../../test/helpers/cron/service-regression-fixtures.js";
import { createDeferred } from "../../../test/helpers/promise.js";
import {
  clearCommandLane,
  enqueueCommandInLane,
  setCommandLaneConcurrency,
} from "../../process/command-queue.js";
import { CommandLane } from "../../process/lanes.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
} from "../../state/openclaw-state-db.js";
import {
  claimCronRunReceiptInDatabase,
  prepareCronRunReceiptClaim,
} from "../store/run-receipt-store.js";
import { saveCronStore } from "../store.js";
import { cronStoreKey } from "../store/key.js";
import { readCronTaskRunHistoryPage } from "../task-run-history.js";
import { enqueueRun } from "./ops-run.js";
import { createCronServiceState } from "./state.js";
import { onTimer } from "./timer.test-support.js";

const manualQueueFixtures = setupCronRegressionFixtures({
  prefix: "cron-manual-run-behind-active-",
});

/**
 * 让一轮 run 的核心挂住（模拟在飞的长轮）：runIsolatedAgentJob 返回一个
 * 手动放行的 Promise，放行前这轮一直在飞。
 */
function createBlockingRunner() {
  let resolveRun:
    | ((value: { status: "ok"; summary?: string }) => void)
    | undefined;
  const started = createDeferred();
  const runner = vi.fn(
    async () =>
      await new Promise<{ status: "ok"; summary?: string }>((resolve) => {
        resolveRun = resolve;
        started.resolve();
      }),
  );
  return {
    runner,
    started,
    finish: (summary = "done") => resolveRun?.({ status: "ok", summary }),
  };
}

describe("cron manual run queued behind an active run (product 2026-11-19)", () => {
  it("queues a user-invoked run when the same job is already running, then executes it after the active run finishes", async () => {
    vi.useRealTimers();
    clearCommandLane(CommandLane.Cron);
    setCommandLaneConcurrency(CommandLane.Cron, 2);

    const store = manualQueueFixtures.makeStorePath();
    const dueAt = Date.parse("2026-02-06T10:05:04.000Z");
    const job = createDueIsolatedJob({
      id: "queued-behind-active-run",
      nowMs: dueAt,
      nextRunAtMs: dueAt,
    });
    await saveCronStore(store.storePath, { version: 1, jobs: [job] });

    const blocking = createBlockingRunner();
    const events: Array<{ action: string; status?: string; runId?: string }> = [];
    const finishedSecondRun = createDeferred();
    let okFinishCount = 0;
    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeat: vi.fn(),
      runIsolatedAgentJob: blocking.runner,
      onEvent: (evt: { jobId: string; action: string; status?: string; runId?: string }) => {
        if (evt.jobId !== job.id) {
          return;
        }
        events.push(evt);
        if (evt.action === "finished" && evt.status === "ok") {
          okFinishCount += 1;
          if (okFinishCount === 2) {
            finishedSecondRun.resolve();
          }
        }
      },
    });

    // 第一轮：定时到点自动执行（占住在飞位）。
    const timerPromise = onTimer(state);
    await blocking.started.promise;
    expect(blocking.runner).toHaveBeenCalledTimes(1);

    // 第二次触发：同一 job 在飞、用户发起（userInvoked）→ 排队而非拒绝。
    const ack = await enqueueRun(state, job.id, "force", { userInvoked: true });
    expect(ack).toMatchObject({ ok: true, enqueued: true, queuedBehindActiveRun: true });

    // 放行第一轮：排队轮应在结束后自动执行（runIsolatedAgentJob 计数 2）。
    // 第二轮 runner 挂住等它自己的放行（blocking runner 每次调用都新挂一个
    // Promise——这里也正好验证「第二起来的确实是排队那轮」）。
    blocking.finish("first");
    await vi.waitFor(() => expect(blocking.runner).toHaveBeenCalledTimes(2), { timeout: 10_000 });
    blocking.finish("second");
    await finishedSecondRun.promise;
    expect(blocking.runner).toHaveBeenCalledTimes(2);

    await timerPromise;
    clearCommandLane(CommandLane.Cron);
    // 排队轮不允许出现「already-running 被拒」的 skipped 终态。
    expect(
      events.some(
        (evt) =>
          evt.action === "finished" &&
          evt.status === "skipped" &&
          String(evt.runId ?? "").includes("skipped before execution: already-running"),
      ),
    ).toBe(false);
  });

  it("still rejects a non-user-invoked enqueue when the same job is already running", async () => {
    vi.useRealTimers();
    clearCommandLane(CommandLane.Cron);
    setCommandLaneConcurrency(CommandLane.Cron, 2);

    const store = manualQueueFixtures.makeStorePath();
    const dueAt = Date.parse("2026-02-06T10:05:04.000Z");
    const job = createDueIsolatedJob({
      id: "enqueue-reject-when-active",
      nowMs: dueAt,
      nextRunAtMs: dueAt,
    });
    await saveCronStore(store.storePath, { version: 1, jobs: [job] });

    const blocking = createBlockingRunner();
    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeat: vi.fn(),
      runIsolatedAgentJob: blocking.runner,
      onEvent: vi.fn(),
    });

    const timerPromise = onTimer(state);
    await blocking.started.promise;

    // 非用户发起（调度/恢复路径）：保持旧拒绝语义，不排队。
    const ack = await enqueueRun(state, job.id, "force");
    expect(ack).not.toMatchObject({ queuedBehindActiveRun: true });

    blocking.finish();
    await timerPromise;
    clearCommandLane(CommandLane.Cron);
  });

  it("keeps the event loop responsive while queued behind a run whose holder is only a persisted state residue", async () => {
    vi.useRealTimers();
    clearCommandLane(CommandLane.Cron);
    setCommandLaneConcurrency(CommandLane.Cron, 2);

    // 2026-11-25（诊断包 533ca878）：app 退出杀网关留下的 run 残留 ——
    // job.state 持 runningAtMs + 一条 status=running 的收据护住它（recompute
    // 不清孤儿 marker），但本进程没有任何 in-process active marker。旧实现里
    // 排队等待循环 waitForCronJobInactive（无 marker 立即 resolve）× run()
    // already-running（全微任务路径）咬合成零退避自旋，微任务自我补充把
    // 事件循环饿死 9 分钟（stdout/日志/HTTP/ws 全静默，直到 SIGKILL）。
    // 这条测试钉住三点：
    // ① 排队期间事件循环必须活着（macrotask timer 能按时 fire）；
    // ② already-running 期间不执行；
    // ③ 退避轮询必须能捡到外部收口（残留清除后排队轮真正执行）。
    const store = manualQueueFixtures.makeStorePath();
    const dueAt = Date.parse("2026-02-06T10:05:04.000Z");
    const job = createDueIsolatedJob({
      id: "queued-behind-state-residue",
      nowMs: dueAt,
      nextRunAtMs: dueAt,
    });
    job.state = { ...job.state, runningAtMs: dueAt - 60_000 };
    await saveCronStore(store.storePath, { version: 1, jobs: [job] });

    // 假 owner：一个挂住的真实子进程（探活 kill(pid,0) 成功 → 收据「活」，
    // 不会在 preflight 的 recompute 里被当孤儿清掉 —— 与真实残留同构）。
    const foreignOwner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600_000)"], {
      stdio: "ignore",
    });
    try {
      const prepared = prepareCronRunReceiptClaim({
        storePath: store.storePath,
        job,
        agentId: job.agentId ?? "main",
        startedAtMs: dueAt - 60_000,
      });
      runOpenClawStateWriteTransaction(({ db }) => {
        claimCronRunReceiptInDatabase({
          database: db,
          prepared,
          resolveAgentId: (current) => current.agentId ?? "main",
        });
        // 收据改为「外域 owner」：探活时进程活着（挂住的子进程）、
        // owner_start_time 不可比对 → 2h horizon 内不被判 stale。
        db.prepare(
          `UPDATE cron_run_receipts
              SET owner_pid = ?, owner_start_time = NULL, started_at_ms = ?, status = 'running'
            WHERE receipt_id = ?`,
        ).run(foreignOwner.pid, dueAt - 60_000, prepared.handle.receiptId);
      });

      const blocking = createBlockingRunner();
      const state = createCronServiceState({
        cronEnabled: true,
        storePath: store.storePath,
        log: noopLogger,
        enqueueSystemEvent: vi.fn(),
        requestHeartbeat: vi.fn(),
        runIsolatedAgentJob: blocking.runner,
        onEvent: vi.fn(),
      });

      const ack = await enqueueRun(state, job.id, "force", { userInvoked: true });
      expect(ack).toMatchObject({ ok: true, enqueued: true, queuedBehindActiveRun: true });

      // ① 事件循环存活：250ms 的 macrotask timer 必须按时 fire。
      // （自旋形态下这个 await 会挂死到测试超时 —— 回归即失败。）
      let loopAlive = false;
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          loopAlive = true;
          resolve();
        }, 250);
      });
      expect(loopAlive).toBe(true);
      // ② already-running 期间不执行。
      expect(blocking.runner).not.toHaveBeenCalled();

      // ③ 外部收口（其他机制清掉残留）：收据置终态 + 内存 job.state 去掉
      // runningAtMs，退避轮询在下一个间隔内捡到并真正执行。
      runOpenClawStateWriteTransaction(({ db }) =>
        db
          .prepare(
            `UPDATE cron_run_receipts SET status = 'interrupted', finished_at_ms = ? WHERE receipt_id = ?`,
          )
          .run(dueAt - 60_000, prepared.handle.receiptId),
      );
      const residueJob = state.store?.jobs.find((entry) => entry.id === job.id);
      expect(residueJob?.state.runningAtMs).toBeTypeOf("number");
      delete residueJob!.state.runningAtMs;
      await vi.waitFor(() => expect(blocking.runner).toHaveBeenCalled(), { timeout: 12_000 });
      blocking.finish("recovered");
      await vi.waitFor(
        () =>
          expect(
            state.store?.jobs.find((entry) => entry.id === job.id)?.state.runningAtMs,
          ).toBeTypeOf("number"),
        { timeout: 10_000 },
      );
      clearCommandLane(CommandLane.Cron);
    } finally {
      foreignOwner.kill();
    }
  });

  it("records a skipped history entry (without cron events) when the active manual run's window covers a due slot", async () => {
    vi.useRealTimers();
    clearCommandLane(CommandLane.Cron);
    setCommandLaneConcurrency(CommandLane.Cron, 1);

    const store = manualQueueFixtures.makeStorePath();
    const baseAt = Date.parse("2026-02-06T10:00:00.000Z");
    // slot 10:05 在手动轮（10:04 起，10:06 止）窗口内 → 被盖住。
    const slotAt = baseAt + 5 * 60_000;
    const job = createDueIsolatedJob({
      id: "slot-overlap-manual-run",
      nowMs: baseAt,
      nextRunAtMs: slotAt,
    });
    await saveCronStore(store.storePath, { version: 1, jobs: [job] });

    const blocking = createBlockingRunner();
    const events: Array<{ action: string; status?: string }> = [];
    const finishedManualRun = createDeferred();
    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeat: vi.fn(),
      runIsolatedAgentJob: blocking.runner,
      onEvent: (evt: { jobId: string; action: string; status?: string }) => {
        if (evt.jobId !== job.id) {
          return;
        }
        events.push(evt);
        if (evt.action === "finished" && evt.status === "ok") {
          finishedManualRun.resolve();
        }
      },
    });

    // 手动 force 轮：时钟整体钉在 10:04（run start = 10:04，slot 10:05 未到）。
    const nowMsSpy = vi.spyOn(state.deps, "nowMs").mockReturnValue(baseAt + 4 * 60_000);
    await enqueueRun(state, job.id, "force", { userInvoked: true });
    await blocking.started.promise;

    // run 执行中推进到 10:06（run end）：start 10:04 < slot 10:05 ≤ end 10:06
    // → slot 落进执行窗口，被手动轮盖住。
    nowMsSpy.mockReturnValue(baseAt + 6 * 60_000);
    blocking.finish("manual");
    await finishedManualRun.promise;
    nowMsSpy.mockRestore();
    // 手动轮收尾后，task ledger 里应有 skipped + overlap 判词的记录。
    const page = readCronTaskRunHistoryPage({
      storeKey: cronStoreKey(store.storePath),
      jobId: job.id,
      limit: 10,
    });
    const overlap = page.entries.find(
      (entry) =>
        entry.status === "skipped" &&
        entry.error === "cron scheduled slot skipped: overlapped by an active manual run",
    );
    expect(overlap).toBeDefined();
    // 不发 cron 事件：对话流里没有任务发起痕迹。
    expect(
      events.some(
        (evt) => evt.action === "finished" && evt.status === "skipped",
      ),
    ).toBe(false);
    clearCommandLane(CommandLane.Cron);
  });
});
