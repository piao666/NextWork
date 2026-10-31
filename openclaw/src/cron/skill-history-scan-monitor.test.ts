import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveSkillHistoryScanMonitorSpecs } from "./skill-history-scan-monitor.js";

const AGENTS = {
  list: [
    { id: "main", default: true, workspace: "/tmp/openclaw-shared" },
    { id: "ops", workspace: "/tmp/openclaw-shared" },
    { id: "solo", workspace: "/tmp/openclaw-solo" },
  ],
  defaults: {},
};

function configFor(historyScanIntervalDays: number | undefined, mode?: string) {
  return {
    agents: AGENTS,
    skills: {
      workshop: {
        autonomous: {
          ...(mode ? { mode } : {}),
          ...(historyScanIntervalDays === undefined ? {} : { historyScanIntervalDays }),
        },
      },
    },
  } as OpenClawConfig;
}

describe("resolveSkillHistoryScanMonitorSpecs", () => {
  it("creates one job per canonical workspace at the configured interval", () => {
    const specs = resolveSkillHistoryScanMonitorSpecs(configFor(3), {
      schedulerSeed: "test-seed",
    });

    expect(specs.map(({ agentId }) => agentId)).toEqual(["main", "solo"]);
    expect(specs.map(({ input }) => input.declarationKey)).toEqual([
      "skill-history-scan:main",
      "skill-history-scan:solo",
    ]);
    expect(specs[0]?.input).toMatchObject({
      name: "skill-history-scan-main",
      displayName: "Skill history scan (main)",
      enabled: true,
      payload: { kind: "skillHistoryScan" },
      schedule: {
        kind: "every",
        everyMs: 3 * 24 * 60 * 60_000,
        anchorMs: expect.any(Number),
      },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
    });
  });

  it.each([1, 3, 7, 30])("converts an interval of %i days into everyMs", (days) => {
    const [spec] = resolveSkillHistoryScanMonitorSpecs(configFor(days), {
      schedulerSeed: "test-seed",
    });
    expect(spec?.input.schedule).toMatchObject({ everyMs: days * 24 * 60 * 60_000 });
  });

  // 2026-10-31：客户端的 3/5/10 分钟调试档位以小数天下发。这里必须真的排出
  // 分钟级 job —— 以前 `intervalDays < 1` 的判定会把它们整批丢成「关闭」。
  it.each([
    [3, 3 * 60_000],
    [5, 5 * 60_000],
    [10, 10 * 60_000],
  ])("converts a %i-minute interval into everyMs", (minutes, expectedEveryMs) => {
    const days = minutes / (24 * 60);
    const [spec] = resolveSkillHistoryScanMonitorSpecs(configFor(days), {
      schedulerSeed: "test-seed",
    });
    expect(spec?.input.schedule).toMatchObject({ everyMs: expectedEveryMs });
    // 必须是安全整数，`every` 调度的持久化校验会拒掉小数。
    expect(Number.isSafeInteger((spec?.input.schedule as { everyMs: number }).everyMs)).toBe(true);
  });

  it("converges no jobs while the interval is disabled or unset", () => {
    expect(resolveSkillHistoryScanMonitorSpecs(configFor(0), { schedulerSeed: "test-seed" })).toEqual(
      [],
    );
    expect(
      resolveSkillHistoryScanMonitorSpecs(configFor(undefined), { schedulerSeed: "test-seed" }),
    ).toEqual([]);
  });

  it("stays enabled regardless of the autonomous mode gate", () => {
    // Scans only ever produce pending proposals, so "off" does not disable them.
    const [spec] = resolveSkillHistoryScanMonitorSpecs(configFor(1, "off"), {
      schedulerSeed: "test-seed",
    });
    expect(spec?.input.enabled).toBe(true);
  });

  it("derives a deterministic anchor from the scheduler seed", () => {
    const first = resolveSkillHistoryScanMonitorSpecs(configFor(3), { schedulerSeed: "test-seed" });
    const repeated = resolveSkillHistoryScanMonitorSpecs(configFor(3), {
      schedulerSeed: "test-seed",
    });
    expect(repeated[0]?.input.schedule).toEqual(first[0]?.input.schedule);
  });
});