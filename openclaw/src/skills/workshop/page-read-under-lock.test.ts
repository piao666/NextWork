/**
 * 工坊页面读取：目标锁被占时不卡、不报错（2026-12-01）。
 *
 * 现场（Windows 测试机）：模型在对话里建 / 改提案时，会长时间占着该技能的目标锁
 * （租期 60s、每 20s 续租）。页面来读列表 / 详情时，`readSkillProposal` 默认要在锁内读，
 * 于是等锁 —— 引擎侧实测 140 多秒才报 `timed out waiting for Skill Workshop target lease`，
 * 客户端 20 秒就超时了 ⇒ 采纳按钮一直灰、提示「数据没读取到」，测试完全没法操作。
 *
 * 修法：页面接口传 `mode: "page"`，等锁上限降到 `TARGET_LEASE_READ_WAIT_MS`，
 * 拿不到就降级为读库里现存的内容。**默认（不传）行为必须一字不变** —— 这两个函数
 * 另有 11 / 7 个调用方（模型的 skill_workshop 工具、CLI、市场融合、回退链、经验沉淀），
 * 它们把「读到的一定是对账过的」当前提。
 *
 * 这里全部用真实的 SQLite 状态库 + 真实的租约锁 + 真实的读函数；「锁被占」用
 * 一个持有目标锁、不马上释放的 Promise 来模拟 —— 正是对话里那个长时间占锁的形态。
 */

import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSkillsRefreshStateForTest } from "../../skills/runtime/refresh-state.js";
import { closeOpenClawStateDatabaseByPath, openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { proposeCreateSkill } from "./service.js";
import {
  inspectSkillProposal,
  listSkillProposals,
  readRequiredProposal,
} from "./service-query.js";
import { readSkillProposal } from "./store.js";
import {
  TARGET_LEASE_READ_WAIT_MS,
  TARGET_LEASE_WAIT_MS,
  withSkillProposalTargetLock,
} from "./target-lock.js";

const tempDirs = createTrackedTempDirs();
const stateDirs = createTrackedTempDirs();
let testEnv: NodeJS.ProcessEnv;
let stateDir = "";

beforeAll(async () => {
  stateDir = await stateDirs.make("openclaw-skill-workshop-pageread-");
  testEnv = {
    ...process.env,
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: undefined,
  };
  await listSkillProposals({ env: testEnv });
});

beforeEach(async () => {
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  vi.stubEnv("OPENCLAW_CONFIG_PATH", path.join(stateDir, "openclaw.json"));
  vi.stubEnv("OPENCLAW_AGENT_DIR", undefined);
  openOpenClawStateDatabase({ env: testEnv }).db.exec(`
    DELETE FROM skill_workshop_proposal_events;
    DELETE FROM skill_workshop_proposal_rollbacks;
    DELETE FROM skill_workshop_rollback_chain;
    DELETE FROM skill_workshop_proposals;
    DELETE FROM state_leases;
  `);
  await fs.rm(path.join(stateDir, "skill-workshop"), { recursive: true, force: true });
});

afterEach(async () => {
  resetSkillsRefreshStateForTest();
  await tempDirs.cleanup();
});

afterAll(async () => {
  closeOpenClawStateDatabaseByPath(resolveOpenClawStateSqlitePath(testEnv));
  vi.unstubAllEnvs();
  await stateDirs.cleanup();
});

const makeWorkspace = async (): Promise<string> => await tempDirs.make("openclaw-skill-workshop-");

async function makePendingProposal(name: string, workspaceDir: string) {
  return await proposeCreateSkill({
    workspaceDir,
    env: testEnv,
    name,
    description: `${name} description`,
    content: `# ${name}\n\nBody.\n`,
  });
}

/**
 * 占住某条提案的目标锁，直到 `release()` 被调用。
 * 返回的 `held` 在锁真正到手后 resolve —— 避免测试在锁还没占上时就开始读。
 */
async function holdTargetLock(record: { target: { skillFile: string } }) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let signalHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    signalHeld = resolve;
  });
  const holding = withSkillProposalTargetLock(
    record as never,
    async () => {
      signalHeld();
      await released;
    },
    { env: testEnv },
    30_000,
  );
  await held;
  return { release, holding };
}

describe("Skill Workshop page reads while the target lease is held", () => {
  it("default read waits for the lease and then times out (behavior unchanged)", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("locked-default", workspaceDir);
    const lock = await holdTargetLock(proposal.record);
    try {
      const started = Date.now();
      // 默认模式：拿不到锁必须照旧报「等锁超时」，不能悄悄降级。
      await expect(
        readSkillProposal(proposal.record.id, { env: testEnv }),
      ).rejects.toMatchObject({ code: "OPENCLAW_STATE_LEASE_TIMEOUT" });
      const elapsed = Date.now() - started;
      // 等满了写操作的上限（而不是新加的短上限）。
      expect(elapsed).toBeGreaterThanOrEqual(TARGET_LEASE_WAIT_MS - 150);
      expect(elapsed).toBeLessThan(TARGET_LEASE_WAIT_MS + 5_000);
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("tolerateLockTimeout returns the stored proposal quickly instead of failing", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("locked-tolerant", workspaceDir);
    const lock = await holdTargetLock(proposal.record);
    try {
      const started = Date.now();
      const read = await readSkillProposal(proposal.record.id, { env: testEnv }, {}, {
        tolerateLockTimeout: true,
      });
      const elapsed = Date.now() - started;
      expect(read).not.toBeNull();
      expect(read?.record.id).toBe(proposal.record.id);
      expect(read?.revisionHash).toBe(proposal.revisionHash);
      // 远低于写操作的 5 秒上限；和短上限同量级。
      expect(elapsed).toBeLessThan(TARGET_LEASE_WAIT_MS);
      expect(elapsed).toBeLessThan(TARGET_LEASE_READ_WAIT_MS + 2_000);
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("inspectSkillProposal in page mode returns the proposal while the lease is held", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("locked-inspect-page", workspaceDir);
    const lock = await holdTargetLock(proposal.record);
    try {
      const started = Date.now();
      const read = await inspectSkillProposal(
        proposal.record.id,
        { agentId: "main", workspaceDir, env: testEnv },
        "page",
      );
      expect(elapsedSince(started)).toBeLessThan(TARGET_LEASE_WAIT_MS);
      expect(read?.record.id).toBe(proposal.record.id);
      // 采纳按钮靠这个哈希点亮 —— 降级读也必须带着它。
      expect(read?.revisionHash).toBe(proposal.revisionHash);
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("inspectSkillProposal in default mode still fails while the lease is held", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("locked-inspect-default", workspaceDir);
    const lock = await holdTargetLock(proposal.record);
    try {
      await expect(
        inspectSkillProposal(proposal.record.id, { agentId: "main", workspaceDir, env: testEnv }),
      ).rejects.toMatchObject({ code: "OPENCLAW_STATE_LEASE_TIMEOUT" });
      // 另一个默认调用方（修订前置用的 readRequiredProposal）同样不变。
      await expect(
        readRequiredProposal(proposal.record.id, workspaceDir, testEnv, "main"),
      ).rejects.toMatchObject({ code: "OPENCLAW_STATE_LEASE_TIMEOUT" });
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("listSkillProposals in page mode returns every proposal while one lease is held", async () => {
    const workspaceDir = await makeWorkspace();
    const free = await makePendingProposal("list-free", workspaceDir);
    const busy = await makePendingProposal("list-busy", workspaceDir);
    const lock = await holdTargetLock(busy.record);
    try {
      const started = Date.now();
      const manifest = await listSkillProposals(
        { agentId: "main", workspaceDir, env: testEnv },
        "page",
      );
      // 被占的那条不该拖住整个列表：总耗时远低于「每条等 5 秒」。
      expect(elapsedSince(started)).toBeLessThan(TARGET_LEASE_WAIT_MS);
      const ids = manifest.proposals.map((entry) => entry.id);
      expect(ids).toContain(free.record.id);
      expect(ids).toContain(busy.record.id);
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("listSkillProposals in default mode still fails while one lease is held", async () => {
    const workspaceDir = await makeWorkspace();
    await makePendingProposal("list-default-free", workspaceDir);
    const busy = await makePendingProposal("list-default-busy", workspaceDir);
    const lock = await holdTargetLock(busy.record);
    try {
      await expect(
        listSkillProposals({ agentId: "main", workspaceDir, env: testEnv }),
      ).rejects.toMatchObject({ code: "OPENCLAW_STATE_LEASE_TIMEOUT" });
    } finally {
      lock.release();
      await lock.holding;
    }
  });

  it("page mode does not change the result when the lease is free", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("unlocked-equal", workspaceDir);
    const [viaPage, viaDefault] = await Promise.all([
      inspectSkillProposal(
        proposal.record.id,
        { agentId: "main", workspaceDir, env: testEnv },
        "page",
      ),
      inspectSkillProposal(
        proposal.record.id,
        { agentId: "main", workspaceDir, env: testEnv },
      ),
    ]);
    expect(viaPage?.revisionHash).toBe(viaDefault?.revisionHash);
    expect(viaPage?.record).toEqual(viaDefault?.record);
  });

  it("tolerateLockTimeout never masks a real storage failure", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await makePendingProposal("missing-proposal", workspaceDir);
    // 读一条作用域里不可见（别的 workspace）的提案：这不是「锁忙」，必须照旧得到空结果，
    // 不能被降级逻辑包装成「读到了」。
    const read = await readSkillProposal(
      proposal.record.id,
      { env: testEnv },
      { workspaceDir: path.join(workspaceDir, "elsewhere") },
      { tolerateLockTimeout: true },
    );
    expect(read).toBeNull();
  });
});

function elapsedSince(started: number): number {
  return Date.now() - started;
}
