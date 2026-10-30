import { describe, expect, it, vi } from "vitest";
import { runSkillHistoryScanReview } from "./history-scan-review.js";

const runEmbeddedAgent = vi.hoisted(() => vi.fn(async () => ({ meta: { durationMs: 1 } })));

vi.mock("../../agents/embedded-agent.js", () => ({ runEmbeddedAgent }));

describe("Skill Workshop history scan review", () => {
  it("locks the model that sized the history projection", async () => {
    await runSkillHistoryScanReview({
      agentId: "main",
      config: {},
      modelRef: { provider: "openai", model: "gpt-test" },
      sessions: [
        {
          instanceId: "session-1",
          sessionKey: "agent:main:main",
          updatedAt: "2026-08-18T00:00:00.000Z",
          modelIterations: 6,
          transcript: "[user]\nRepair it.\n\n[assistant]\nDone.",
        },
      ],
      workspaceDir: "/tmp/openclaw-history-scan-review",
    });

    expect(runEmbeddedAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai",
        model: "gpt-test",
        modelSelectionLocked: true,
        modelFallbacksOverride: [],
      }),
    );
  });

  // 2026-10-30 现场：不传这个开关时 `update`/`patch`/`prepare_patch` 被整条剥掉，
  // 审阅官对「已装技能 + 零 pending 提案」无路可走，136 秒零产出。`read` 也依赖它。
  it("allows update proposals so an installed skill without a pending proposal is reachable", async () => {
    await runSkillHistoryScanReview({
      agentId: "main",
      config: {},
      modelRef: { provider: "openai", model: "gpt-test" },
      sessions: [
        {
          instanceId: "session-1",
          sessionKey: "agent:main:main",
          updatedAt: "2026-08-18T00:00:00.000Z",
          modelIterations: 6,
          transcript: "[user]\nRepair it.\n\n[assistant]\nDone.",
        },
      ],
      workspaceDir: "/tmp/openclaw-history-scan-review",
    });

    expect(runEmbeddedAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        skillWorkshopProposalOnly: true,
        skillWorkshopUpdateProposals: true,
        // 2026-10-30 需求方口径：历史扫描只做更新，不做新建。
        skillWorkshopDenyCreate: true,
      }),
    );
  });
});
