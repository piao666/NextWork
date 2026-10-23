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