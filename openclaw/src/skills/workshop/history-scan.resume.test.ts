import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { closeOpenClawStateDatabaseForTest } from "../../state/openclaw-state-db.js";
import type { SkillHistoryScanCandidate } from "./history-scan-candidates.js";
import type { SkillHistoryScanPromptSession } from "./history-scan-prompt.js";

type ReadHistoryScanSession = (
  params: Parameters<typeof import("./history-scan-transcript.js").readHistoryScanSession>[0],
) => Promise<SkillHistoryScanPromptSession | undefined>;
type RunSkillHistoryScanReview =
  typeof import("./history-scan-review.js").runSkillHistoryScanReview;

const mocks = vi.hoisted(() => ({
  candidates: [] as SkillHistoryScanCandidate[],
  getProgress: vi.fn(async () => ({ mutationCount: 0, proposalIds: [] as string[] })),
  readSession: vi.fn<ReadHistoryScanSession>(),
  review: vi.fn<RunSkillHistoryScanReview>(),
  // 每次 `listHistoryScanCandidates` 收到的窗口起点，用来断言「中断后窗口不换」。
  sinceMsCalls: [] as (number | undefined)[],
}));

vi.mock("../../agents/agent-scope.js", () => ({
  resolveAgentConfig: vi.fn(() => undefined),
  resolveAgentDir: vi.fn(() => "/tmp/openclaw-history-scan-agent"),
}));

vi.mock("../../agents/embedded-agent-runner/model.js", () => ({
  resolveModelAsync: vi.fn(async () => ({
    model: { contextTokens: 8_192, contextWindow: 8_192 },
  })),
}));

vi.mock("../../agents/embedded-agent-runner/runs.js", () => ({
  isEmbeddedAgentRunActive: vi.fn(() => false),
}));

vi.mock("../../agents/model-selection-config.js", () => ({
  resolveDefaultModelForAgent: vi.fn(() => ({ model: "gpt-5.5", provider: "openai" })),
}));

vi.mock("./history-scan-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./history-scan-candidates.js")>()),
  listHistoryScanCandidates: vi.fn(
    (_params: unknown, options: { sinceMs?: number } = {}) => {
      mocks.sinceMsCalls.push(options.sinceMs);
      return mocks.candidates;
    },
  ),
  selectSkillHistoryScanCandidates: vi.fn(
    (params: { candidates: readonly SkillHistoryScanCandidate[] }) => [...params.candidates],
  ),
}));

vi.mock("./history-scan-review.js", () => ({
  HISTORY_SCAN_SESSION_SEGMENT: "skill-workshop-history-scan",
  runSkillHistoryScanReview: (...args: Parameters<RunSkillHistoryScanReview>) =>
    mocks.review(...args),
}));

vi.mock("./history-scan-transcript.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./history-scan-transcript.js")>()),
  readHistoryScanSession: (...args: Parameters<ReadHistoryScanSession>) =>
    mocks.readSession(...args),
}));

vi.mock("./service.js", () => ({
  getSkillProposalRunProgress: mocks.getProgress,
}));

import {
  historyScanStateKey,
  historyScanStore,
  type SkillHistoryScanScope,
} from "./history-scan-state.js";
import { runSkillHistoryScan } from "./history-scan.js";

function candidate(instanceId: string, updatedAtMs: number): SkillHistoryScanCandidate {
  return {
    instanceId,
    sessionKey: `agent:main:${instanceId}`,
    updatedAtMs,
    entry: {
      sessionId: instanceId,
      updatedAt: updatedAtMs,
    },
  };
}

describe("Skill Workshop history scan resume", () => {
  it("excludes malformed sessions before checkpointing and replays the same batch", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-history-scan-resume-"));
    const workspaceDir = path.join(tempDir, "workspace");
    const storePath = path.join(tempDir, "sessions.json");
    const env = { ...process.env, OPENCLAW_STATE_DIR: path.join(tempDir, "state") };
    const validUpdatedAtMs = Date.parse("2026-07-16T12:00:00.000Z");
    const invalid = candidate("invalid", validUpdatedAtMs + 1_000);
    const valid = candidate("valid", validUpdatedAtMs);
    const reviewedBatches: string[][] = [];
    mocks.candidates = [invalid, valid];
    mocks.readSession.mockImplementation(async ({ candidate: selected }) => ({
      instanceId: selected.instanceId,
      sessionKey: selected.sessionKey,
      updatedAt:
        selected.instanceId === invalid.instanceId
          ? "not-a-date"
          : new Date(selected.updatedAtMs).toISOString(),
      modelIterations: 6,
      transcript: `completed transcript for ${selected.instanceId}`,
    }));
    mocks.review
      .mockImplementationOnce(async ({ sessions }) => {
        reviewedBatches.push(sessions.map((session) => session.instanceId));
        throw new Error("simulated interrupted history scan");
      })
      .mockImplementationOnce(async ({ onComplete, sessions }) => {
        reviewedBatches.push(sessions.map((session) => session.instanceId));
        await onComplete?.(0);
        return 0;
      });
    const params = {
      agentId: "main",
      config: { session: { store: storePath } },
      env,
      workspaceDir,
    } satisfies SkillHistoryScanScope;

    await fs.mkdir(workspaceDir, { recursive: true });
    try {
      await expect(runSkillHistoryScan(params)).rejects.toThrow(
        "simulated interrupted history scan",
      );
      const stateKey = historyScanStateKey(params.agentId, workspaceDir, storePath);
      expect(historyScanStore(env).lookup(stateKey)?.pending?.sessionCursors).toEqual([
        { instanceId: valid.instanceId, updatedAtMs: validUpdatedAtMs },
      ]);

      await expect(runSkillHistoryScan(params)).resolves.toMatchObject({
        lastScanReviewed: 1,
      });
      expect(reviewedBatches).toEqual([["valid"], ["valid"]]);
      expect(mocks.getProgress).toHaveBeenCalledTimes(1);
    } finally {
      closeOpenClawStateDatabaseForTest();
      await fs.rm(tempDir, { recursive: true, force: true });
      vi.clearAllMocks();
      mocks.candidates = [];
    }
  });

  it("pins the window start when a scan breaks off before the window drains", async () => {
    // 需求方口径（2026-10-31）：「断开扫描的时候要记录时间」。
    // 单批只有 20 个会话 / 60 个候选的预算，本窗口没扫完就中断时，必须把这一批的
    // 起点写进状态（`windowStartAt`），下一批——哪怕是进程重启后的下一批——
    // 仍从同一个起点补齐，而不是从新的 `lastScanAt` 起算把剩余候选漏掉。
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-history-scan-window-"));
    const workspaceDir = path.join(tempDir, "workspace");
    const storePath = path.join(tempDir, "sessions.json");
    const env = { ...process.env, OPENCLAW_STATE_DIR: path.join(tempDir, "state") };
    const params = {
      agentId: "main",
      config: {
        session: { store: storePath },
        skills: { workshop: { autonomous: { historyScanIntervalDays: 3 } } },
      },
      env,
      workspaceDir,
    } satisfies SkillHistoryScanScope;
    // 候选数超过单批 60 上限 ⇒ `considered` 必然短于 `eligible` ⇒ 窗口没走完。
    mocks.candidates = Array.from({ length: 61 }, (_, index) =>
      candidate(`session-${index}`, 1_700_000_000_000 + index),
    );
    mocks.sinceMsCalls = [];
    mocks.readSession.mockImplementation(async ({ candidate: selected }) => ({
      instanceId: selected.instanceId,
      sessionKey: selected.sessionKey,
      updatedAt: new Date(selected.updatedAtMs).toISOString(),
      modelIterations: 6,
      transcript: `transcript for ${selected.instanceId}`,
    }));
    mocks.review.mockImplementationOnce(async () => {
      throw new Error("simulated interrupted history scan");
    });

    await fs.mkdir(workspaceDir, { recursive: true });
    try {
      await expect(runSkillHistoryScan(params)).rejects.toThrow(
        "simulated interrupted history scan",
      );
      const stateKey = historyScanStateKey(params.agentId, workspaceDir, storePath);
      const pendingNext = historyScanStore(env).lookup(stateKey)?.pending?.next;
      expect(pendingNext?.windowStartAt).toBeDefined();

      const firstWindowStartMs = mocks.sinceMsCalls[0];
      expect(firstWindowStartMs).toBeDefined();
      expect(Date.parse(pendingNext!.windowStartAt!)).toBe(firstWindowStartMs);

      // 恢复那一批：即使顶层已有 `lastScanAt`，窗口起点也必须原样沿用粘住的值。
      mocks.review.mockImplementationOnce(async ({ onComplete }) => {
        await onComplete?.(0);
        return 0;
      });
      // 恢复批的会话数受 transcript 预算限制（不是 20），这里只验证它确实跑起来了。
      await expect(runSkillHistoryScan(params)).resolves.toMatchObject({
        lastScanReviewed: expect.any(Number),
      });

      expect(mocks.sinceMsCalls).toHaveLength(2);
      expect(mocks.sinceMsCalls[1]).toBe(firstWindowStartMs);
    } finally {
      closeOpenClawStateDatabaseForTest();
      await fs.rm(tempDir, { recursive: true, force: true });
      vi.clearAllMocks();
      mocks.candidates = [];
      mocks.sinceMsCalls = [];
    }
  });
});
