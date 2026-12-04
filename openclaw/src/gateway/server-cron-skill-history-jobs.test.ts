import { describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { CronJob } from "../cron/types.js";
import { reconcileSkillHistoryScanJobs } from "./server-cron-skill-history-jobs.js";

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function monitorJob(agentId: string, id = `job-${agentId}`): CronJob {
  return {
    id,
    declarationKey: `skill-history-scan:${agentId}`,
    name: `skill-history-scan-${agentId}`,
    displayName: `Skill history scan (${agentId})`,
    enabled: true,
    createdAtMs: 1,
    updatedAtMs: 1,
    agentId,
    schedule: { kind: "every", everyMs: 3 * 24 * 60 * 60_000 },
    sessionTarget: "main",
    wakeMode: "next-heartbeat",
    payload: { kind: "skillHistoryScan" },
    state: {},
  } as CronJob;
}

describe("reconcileSkillHistoryScanJobs", () => {
  it("adds desired monitors and prunes stale monitors", async () => {
    const add = vi.fn(
      async (
        input: { declarationKey?: string },
        _options?: { enabledExplicit?: boolean; systemOwned?: boolean },
      ) => ({ job: input }),
    );
    const remove = vi.fn(async () => ({ ok: true }));
    const list = vi.fn(async () => [
      monitorJob("main"),
      monitorJob("stale"),
      {
        ...monitorJob("collider"),
        id: "user-job",
        payload: { kind: "systemEvent", text: "user job" },
      } as CronJob,
    ]);
    const cfg = {
      agents: {
        list: [
          { id: "main", default: true, workspace: "/tmp/openclaw-shared" },
          { id: "ops", workspace: "/tmp/openclaw-shared" },
        ],
      },
      skills: { workshop: { autonomous: { historyScanIntervalDays: 3 } } },
    } as OpenClawConfig;

    await reconcileSkillHistoryScanJobs({
      cron: { add, list, remove } as never,
      cfg,
      logger,
    });

    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.calls[0]?.[0]).toMatchObject({
      declarationKey: "skill-history-scan:main",
      enabled: true,
      payload: { kind: "skillHistoryScan" },
      schedule: { kind: "every", everyMs: 3 * 24 * 60 * 60_000 },
    });
    expect(add.mock.calls[0]?.[1]).toMatchObject({
      enabledExplicit: true,
      systemOwned: true,
    });
    expect(remove).toHaveBeenCalledWith("job-stale", { systemOwned: true });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  // 2026-12-04（扫描任务合并为全局一个）：升级现场 —— 引擎任务库里还留着旧版按工作区
  // 各建的一个任务（测试机 13 个：main + 12 个分身）。收敛后必须只剩全局那一个，
  // 其余 12 个全部删除，否则升级后新旧任务并存，刷新频率比修之前还高。
  it("removes the legacy per-workspace monitors left over from before the merge", async () => {
    const legacyAgentIds = ["main", "212d8ce7", "27dccb2d", "2aecd660", "53ef56dc", "549fbb5d"];
    const add = vi.fn(async (input: { declarationKey?: string }) => ({ job: input }));
    const remove = vi.fn(async () => ({ ok: true }));
    const list = vi.fn(async () => legacyAgentIds.map((agentId) => monitorJob(agentId)));
    const cfg = {
      agents: {
        list: [
          { id: "main", default: true, workspace: "/tmp/openclaw-shared" },
          { id: "212d8ce7", workspace: "/tmp/openclaw-ws-1" },
          { id: "27dccb2d", workspace: "/tmp/openclaw-ws-2" },
        ],
      },
      skills: { workshop: { autonomous: { historyScanIntervalDays: 3 } } },
    } as OpenClawConfig;

    await reconcileSkillHistoryScanJobs({
      cron: { add, list, remove } as never,
      cfg,
      logger,
    });

    // 只收敛出一个全局任务；除 main 以外的旧任务全部删除（main 那个标识不变，原地复用）。
    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.calls[0]?.[0]).toMatchObject({ declarationKey: "skill-history-scan:main" });
    expect(remove.mock.calls.map(([id]) => id)).toEqual(
      legacyAgentIds.filter((agentId) => agentId !== "main").map((agentId) => `job-${agentId}`),
    );
    expect(remove).toHaveBeenCalledTimes(legacyAgentIds.length - 1);
  });

  it("prunes every monitor row once the interval is disabled", async () => {
    const add = vi.fn(async () => ({ ok: true }));
    const remove = vi.fn(async () => ({ ok: true }));
    const list = vi.fn(async () => [monitorJob("main"), monitorJob("ops")]);
    const cfg = {
      agents: { list: [{ id: "main", workspace: "/tmp/openclaw-shared" }] },
      skills: { workshop: { autonomous: { historyScanIntervalDays: 0 } } },
    } as OpenClawConfig;

    await reconcileSkillHistoryScanJobs({
      cron: { add, list, remove } as never,
      cfg,
      logger,
    });

    expect(add).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith("job-main", { systemOwned: true });
    expect(remove).toHaveBeenCalledWith("job-ops", { systemOwned: true });
    expect(remove).toHaveBeenCalledTimes(2);
  });
});