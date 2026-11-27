// 2026-11-25（诊断包 533ca878）：Electron 宿主杀网关后落下的死亡台账
// （killed-gateway-owners.json）必须让新网关把「上个网关留下的 run 收据」
// 直接判死——替代 pid 探活/ps 探针的时运（复用+探针失手时死收据挂满 2h
// horizon：任务列表显示运行中、手动重试被判 already-running）。
// 钉住四点：台账命中判 stale；startedAtMs 晚于 killedAtMs（pid 复用后的
// 新进程）不命中；台账缺失/损坏时回到常规探活；同 pid 只认最新时刻。
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveOpenClawStateSqliteDir } from "../../state/openclaw-state-db.paths.js";
import {
  isCronRunReceiptOwnerStale,
  resetKilledGatewayOwnersForTest,
} from "./run-receipt-store.js";

// 台账路径跟 OPENCLAW_STATE_DIR 走；每个用例期间钉到临时目录，绝不碰真实
// state。台账缓存（confirmedDeadGatewayOwners）每用例重置，配合 stub 生效。
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cron-killed-owners-"));
const ledgerPath = path.join(stateRoot, "state", "killed-gateway-owners.json");

const spawnedChildren: ReturnType<typeof spawn>[] = [];

function spawnSleeper(): number {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600_000)"], {
    stdio: "ignore",
  });
  spawnedChildren.push(child);
  return child.pid!;
}

function writeLedger(entries: Array<{ pid: number; killedAtMs: number }>): void {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(entries), "utf8");
}

beforeEach(() => {
  vi.stubEnv("OPENCLAW_STATE_DIR", stateRoot);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetKilledGatewayOwnersForTest();
  for (const child of spawnedChildren.splice(0)) {
    child.kill();
  }
});

afterAll(() => {
  fs.rmSync(stateRoot, { recursive: true, force: true });
});

describe("killed-gateway-owner ledger in ownerStale", () => {
  it("marks a receipt stale when its owner pid matches the ledger (owner started before the kill)", async () => {
    vi.useRealTimers();
    const pid = spawnSleeper();
    const killedAtMs = Date.now();
    writeLedger([{ pid, killedAtMs }]);

    // 收据 owner：探活活进程、start time 不可比对（复用/探针失手形态）——
    // 台账命中优先于 2h horizon。
    expect(
      isCronRunReceiptOwnerStale({
        receiptId: "receipt-ledger-hit",
        ownerPid: pid,
        ownerStartTime: null,
        startedAtMs: killedAtMs - 1_000,
      }),
    ).toBe(true);
  });

  it("does not hit the ledger for a reused pid whose receipt started after the kill", async () => {
    vi.useRealTimers();
    const pid = spawnSleeper();
    const killedAtMs = Date.now();
    writeLedger([{ pid, killedAtMs }]);

    // pid 复用后的新进程：收据 startedAtMs 晚于杀死时刻 → 不命中 →
    // 常规探活判活（进程真实存活）。
    expect(
      isCronRunReceiptOwnerStale({
        receiptId: "receipt-pid-reuse",
        ownerPid: pid,
        ownerStartTime: null,
        startedAtMs: killedAtMs + 1_000,
      }),
    ).toBe(false);
  });

  it("falls back to normal liveness probing when the ledger is missing or corrupt", async () => {
    vi.useRealTimers();
    const pid = spawnSleeper();
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(ledgerPath, "{not-json", "utf8");

    // 损坏台账 = 无已知死亡 owner；活进程判活。
    expect(
      isCronRunReceiptOwnerStale({
        receiptId: "receipt-corrupt-ledger",
        ownerPid: pid,
        ownerStartTime: null,
        startedAtMs: Date.now() - 1_000,
      }),
    ).toBe(false);
  });

  it("honors only the newest kill time per pid", async () => {
    vi.useRealTimers();
    const pid = spawnSleeper();
    const now = Date.now();
    // 同 pid 两条：旧 kill 时刻早于收据启动 → 只有最新那条生效。
    writeLedger([
      { pid, killedAtMs: now - 60_000 },
      { pid, killedAtMs: now },
    ]);

    expect(
      isCronRunReceiptOwnerStale({
        receiptId: "receipt-latest-wins",
        ownerPid: pid,
        ownerStartTime: null,
        startedAtMs: now - 30_000,
      }),
    ).toBe(true);
    expect(
      isCronRunReceiptOwnerStale({
        receiptId: "receipt-after-latest",
        ownerPid: pid,
        ownerStartTime: null,
        startedAtMs: now + 1_000,
      }),
    ).toBe(false);
  });
});
