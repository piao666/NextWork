import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { runSkillHistoryScanForAllAgents, runSkillHistoryScanForAgent } from "./history-scan-cron.js";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  runSkillHistoryScan: vi.fn(),
}));

vi.mock("../../agents/agent-scope.js", () => ({
  resolveAgentWorkspaceDir: (_cfg: unknown, agentId: string) => `/tmp/openclaw-workshop-${agentId}`,
  listAgentIds: () => ["main", "solo"],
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
        workspaceDir: "/tmp/openclaw-workshop-main",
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
// ── 2026-12-04 全局扫描入口 ──────────────────────────────────────────────
// 扫描任务合并为全局一个后由它执行：依次扫描所有工作区，并把「本次真正审阅的会话数 /
// 产出的提案数 / 扫描过的工作区数」带出去。客户端据此决定要不要刷新提案列表。
describe("runSkillHistoryScanForAllAgents", () => {
  const stateAt = (lastScanAt: string | undefined, extra: Record<string, unknown> = {}) => ({
    hasScanned: true,
    hasMore: false,
    ...(lastScanAt ? { lastScanAt } : {}),
    lastScanReviewed: 0,
    lastScanIdeas: 0,
    ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports zeros when no workspace has candidates (the idle-scan case)", async () => {
    // 空转：没有技能达到扫描条件 ⇒ 扫描核心返回上一轮状态的拷贝，lastScanAt 不变。
    // 此前这种情况与「审了 20 个会话出了 3 条提案」返回同一句 ok，客户端只能每次都刷新。
    const before = stateAt("2026-12-04T01:00:00.000Z");
    mocks.lookup.mockReturnValue(before);
    mocks.runSkillHistoryScan.mockResolvedValue(before);

    await expect(
      runSkillHistoryScanForAllAgents({ config: configFor(3) }),
    ).resolves.toMatchObject({
      status: "ok",
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 0,
    });
    // 两个工作区（main / solo）各扫了一次，只是都没有候选。
    expect(mocks.runSkillHistoryScan).toHaveBeenCalledTimes(2);
  });

  it("sums the per-workspace deltas when workspaces produced proposals", async () => {
    // 每个工作区：扫描前后 lastScanAt 不同 ⇒ 真跑了一次，取 lastScanReviewed / lastScanIdeas。
    // 时间戳必须逐次推进：若「扫描后」与下一个工作区的「扫描前」相同，就会被正确地
    // 判成「这一轮没真跑」，所以这里每调一次扫描核心就往前拨一小时。
    let hour = 1;
    const at = () => `2026-12-04T0${hour}:00:00.000Z`;
    mocks.lookup.mockImplementation(() => stateAt(at(), { lastScanReviewed: 10, lastScanIdeas: 2 }));
    mocks.runSkillHistoryScan.mockImplementation(async () => {
      hour += 1;
    });

    await expect(
      runSkillHistoryScanForAllAgents({ config: configFor(3) }),
    ).resolves.toMatchObject({
      status: "ok",
      reviewedSessions: 20,
      ideasFound: 4,
      scannedWorkspaces: 2,
    });
  });

  it("does not count an interrupted-batch recovery as new output", async () => {
    // 恢复一次被中断的扫描：只把中断前已算出的提案数补进总数，不更新 lastScanAt。
    // 总数变了但没有产生新提案，不能让客户端误以为有新提案而刷新。
    const before = stateAt("2026-12-04T01:00:00.000Z", { ideasFound: 3, pending: { direction: "newer" } });
    mocks.lookup.mockReturnValue(before);
    mocks.runSkillHistoryScan.mockImplementation(async () => {
      mocks.lookup.mockReturnValue(stateAt("2026-12-04T01:00:00.000Z", { ideasFound: 5 }));
    });

    await expect(
      runSkillHistoryScanForAllAgents({ config: configFor(3) }),
    ).resolves.toMatchObject({
      status: "ok",
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 0,
    });
  });

  it("keeps scanning the remaining workspaces when one of them fails", async () => {
    // 与合并前各任务互不影响一致：一个工作区失败不该让其余工作区这一轮不扫。
    let call = 0;
    mocks.runSkillHistoryScan.mockImplementation(async () => {
      call += 1;
      if (call === 1) throw new Error("workspace one exploded");
    });

    const result = await runSkillHistoryScanForAllAgents({ config: configFor(3) });

    expect(result).toMatchObject({ status: "error" });
    expect(mocks.runSkillHistoryScan).toHaveBeenCalledTimes(2);
  });

  it("skips entirely while the interval is disabled", async () => {
    await expect(
      runSkillHistoryScanForAllAgents({ config: configFor(0) }),
    ).resolves.toMatchObject({
      status: "skipped",
      reviewedSessions: 0,
      ideasFound: 0,
      scannedWorkspaces: 0,
    });
    expect(mocks.runSkillHistoryScan).not.toHaveBeenCalled();
  });
});
