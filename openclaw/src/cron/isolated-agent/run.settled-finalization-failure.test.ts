// Regression tests: settled-turn finalization failure must surface as an honest
// cron failure instead of masquerading as a normal (silent) completion.
// 灰度包 0007ba52（2026-11-13 周报静默丢案）回归：
//   1) cron 收尾（run-finalize）必须把 settledTurnFinalizationOutcome="failed" 判成 fatal；
//   2) 执行器延迟终态必须为补答失败发 lifecycle phase=error，正常轮发唯一的 phase=end。
import { describe, expect, it } from "vitest";
import { onAgentEvent } from "../../infra/agent-events.js";
import { makeIsolatedAgentParamsFixture } from "./job-fixtures.js";
import { setupRunCronIsolatedAgentTurnSuite } from "./run.suite-helpers.js";
import {
  loadRunCronIsolatedAgentTurn,
  runWithModelFallbackMock,
} from "./run.test-harness.js";

const runCronIsolatedAgentTurn = await loadRunCronIsolatedAgentTurn();

function mockAgentRun({
  provider = "anthropic",
  model = "claude-opus-4-8",
  usage = { input: 10, output: 0 },
  meta = {},
  ...result
}: {
  provider?: string;
  model?: string;
  usage?: { input: number; output: number };
  meta?: Record<string, unknown>;
  [key: string]: unknown;
} = {}) {
  runWithModelFallbackMock.mockResolvedValueOnce({
    result: {
      payloads: [],
      ...result,
      meta: { agentMeta: { usage }, ...meta },
    },
    provider,
    model,
    attempts: [],
  });
}

function collectTerminalLifecycleEvents(): {
  events: Array<{ runId?: string; phase?: string; data: Record<string, unknown> }>;
  unsubscribe: () => void;
} {
  const events: Array<{ runId?: string; phase?: string; data: Record<string, unknown> }> = [];
  const unsubscribe = onAgentEvent((evt) => {
    if (typeof evt !== "object" || evt === null) return;
    const payload = evt as { stream?: unknown; runId?: string; data?: unknown };
    if (payload.stream !== "lifecycle") return;
    const data = payload.data as Record<string, unknown> | undefined;
    if (data?.phase !== "end" && data?.phase !== "error") return;
    events.push({ runId: payload.runId, phase: data?.phase as string, data: data ?? {} });
  });
  return { events, unsubscribe };
}

describe("runCronIsolatedAgentTurn - settled-turn finalization failure", () => {
  setupRunCronIsolatedAgentTurnSuite();

  it("marks a failed settled-turn finalization as a cron error with the preserved message", async () => {
    mockAgentRun({
      provider: "openai",
      model: "gpt-5.4",
      usage: { input: 0, output: 0 },
      meta: {
        settledTurnFinalizationOutcome: "failed",
        settledTurnFinalizationErrorMessage:
          "Settled-turn finalization completed without a visible answer",
      },
    });

    const result = await runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture());

    expect(result.status).toBe("error");
    expect(result.error).toBe("Settled-turn finalization completed without a visible answer");
  });

  it("falls back to a generic failure text when the finalizer left no message", async () => {
    mockAgentRun({
      provider: "openai",
      model: "gpt-5.4",
      usage: { input: 0, output: 0 },
      meta: { settledTurnFinalizationOutcome: "failed" },
    });

    const result = await runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture());

    expect(result.status).toBe("error");
    expect(result.error).toContain("finalization");
  });

  it("emits an honest lifecycle error terminal for a failed settled-turn finalization", async () => {
    mockAgentRun({
      provider: "openai",
      model: "gpt-5.4",
      usage: { input: 0, output: 0 },
      meta: {
        settledTurnFinalizationOutcome: "failed",
        settledTurnFinalizationErrorMessage:
          "Settled-turn finalization completed without a visible answer",
      },
    });
    const collector = collectTerminalLifecycleEvents();

    try {
      await runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture());
    } finally {
      collector.unsubscribe();
    }

    expect(collector.events).toHaveLength(1);
    expect(collector.events[0]?.phase).toBe("error");
    expect(collector.events[0]?.data.error).toBe(
      "Settled-turn finalization completed without a visible answer",
    );
  });

  it("emits exactly one lifecycle end terminal for a normal run", async () => {
    mockAgentRun({
      provider: "openai",
      model: "gpt-5.4",
      usage: { input: 0, output: 0 },
      payloads: [{ text: "weekly report" }],
    });
    const collector = collectTerminalLifecycleEvents();

    try {
      await runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture());
    } finally {
      collector.unsubscribe();
    }

    expect(collector.events).toHaveLength(1);
    expect(collector.events[0]?.phase).toBe("end");
  });

  it("emits a lifecycle error terminal when the run itself fails", async () => {
    mockAgentRun({
      provider: "openai",
      model: "gpt-5.4",
      usage: { input: 0, output: 0 },
      meta: { error: { kind: "provider_error", message: "model provider unreachable" } },
    });
    const collector = collectTerminalLifecycleEvents();

    try {
      await runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture());
    } finally {
      collector.unsubscribe();
    }

    expect(collector.events).toHaveLength(1);
    expect(collector.events[0]?.phase).toBe("error");
    expect(collector.events[0]?.data.error).toBe("model provider unreachable");
  });
});
