import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { runSkillHistoryScanForAgent } from "./history-scan-cron.js";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  runSkillHistoryScan: vi.fn(),
}));

vi.mock("../../agents/agent-scope.js", () => ({
  resolveAgentWorkspaceDir: () => "/tmp/openclaw-workshop",
}));
vi.mock("../../agents/utils/paths.js", () => ({ canonicalizePath: (value: string) => value }));
vi.mock("../../config/sessions/paths.js", () => ({
  resolveSessionStorePathCore: () => "/tmp/openclaw-sessions",
}));
vi.mock("./history-scan.js", () => ({ runSkillHistoryScan: mocks.runSkillHistoryScan }));
vi.mock("./history-scan-state.js", () => ({
  historyScanStateKey: () => "state-key",
  historyScanStore: () => ({ lookup: mocks.lookup }),
  isStoredHistoryScanState: (value: unknown) => typeof value === "object" && value !== null,
}));

function configFor(historyScanIntervalDays: number): OpenClawConfig {
  return {
    skills: { workshop: { autonomous: { historyScanIntervalDays } } },
  } as OpenClawConfig;
}

describe("runSkillHistoryScanForAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runSkillHistoryScan.mockResolvedValue({ hasScanned: true });
  });

  it("skips without touching the scan core while the interval is disabled", async () => {
    await expect(
      runSkillHistoryScanForAgent({ config: configFor(0), agentId: "main" }),
    ).resolves.toMatchObject({ status: "skipped", summary: "skill history scan disabled" });
    expect(mocks.runSkillHistoryScan).not.toHaveBeenCalled();
  });

  it("scans the older direction on a fresh workspace", async () => {
    mocks.lookup.mockReturnValue(undefined);

    await expect(
      runSkillHistoryScanForAgent({ config: configFor(3), agentId: "main" }),
    ).resolves.toMatchObject({ status: "ok", summary: "skill history scan completed" });

    expect(mocks.runSkillHistoryScan).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "main",
        direction: "older",
        workspaceDir: "/tmp/openclaw-workshop",
      }),
    );
  });

  it("keeps scanning older while more history remains", async () => {
    mocks.lookup.mockReturnValue({ hasScanned: true, hasMore: true });

    await runSkillHistoryScanForAgent({ config: configFor(3), agentId: "main" });

    expect(mocks.runSkillHistoryScan).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "older" }),
    );
  });

  it("flips to the newer direction once the backlog is exhausted", async () => {
    mocks.lookup.mockReturnValue({ hasScanned: true, hasMore: false });

    await runSkillHistoryScanForAgent({ config: configFor(3), agentId: "main" });

    expect(mocks.runSkillHistoryScan).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "newer" }),
    );
  });

  it("reuses the stored direction of an interrupted batch", async () => {
    // The scan core rejects a direction flip mid-batch, so an interrupted
    // "newer" run must resume as "newer" even though the backlog looks empty.
    mocks.lookup.mockReturnValue({ hasScanned: true, hasMore: true, pending: { direction: "newer" } });

    await runSkillHistoryScanForAgent({ config: configFor(3), agentId: "main" });

    expect(mocks.runSkillHistoryScan).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "newer" }),
    );
  });

  it("wraps scan failures into an error outcome", async () => {
    mocks.lookup.mockReturnValue(undefined);
    mocks.runSkillHistoryScan.mockRejectedValue(new Error("scan exploded"));

    await expect(
      runSkillHistoryScanForAgent({ config: configFor(3), agentId: "main" }),
    ).resolves.toMatchObject({
      status: "error",
      summary: expect.stringContaining("scan exploded"),
    });
  });

  it("refuses to start when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    await expect(
      runSkillHistoryScanForAgent({
        config: configFor(3),
        agentId: "main",
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/);
    expect(mocks.runSkillHistoryScan).not.toHaveBeenCalled();
  });
});