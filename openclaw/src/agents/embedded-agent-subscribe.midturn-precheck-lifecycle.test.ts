// A mid-turn precheck stop is an internal retry signal: the attempt runner
// truncates tool results and resumes the SAME run. Publishing it as a terminal
// lifecycle error made lifecycle consumers — the desktop sidebar, cron
// settlement — mark a live run as failed while it kept working.
import { describe, expect, it, vi } from "vitest";
import {
  createSubscribedSessionHarness,
  emitAssistantLifecycleErrorAndEnd,
} from "./embedded-agent-subscribe.e2e-harness.js";
import { MID_TURN_PRECHECK_ERROR_MESSAGE } from "./embedded-agent-runner/run/midturn-precheck.js";

function lifecycleEvents(calls: Array<unknown[]>): Array<{ data?: { phase?: unknown } }> {
  return calls
    .map(([event]) => event as { stream?: unknown; data?: { phase?: unknown } })
    .filter((event) => event?.stream === "lifecycle") as Array<{ data?: { phase?: unknown } }>;
}

describe("subscribeEmbeddedAgentSession mid-turn precheck retries", () => {
  it("suppresses the terminal lifecycle event for a mid-turn precheck retry", () => {
    const onAgentEvent = vi.fn();
    const { emit } = createSubscribedSessionHarness({
      runId: "run-midturn-precheck",
      sessionKey: "test-session",
      onAgentEvent,
    });

    emitAssistantLifecycleErrorAndEnd({
      emit,
      errorMessage: MID_TURN_PRECHECK_ERROR_MESSAGE,
    });

    expect(lifecycleEvents(onAgentEvent.mock.calls)).toEqual([]);
  });

  it("still reports a terminal lifecycle error for an ordinary assistant failure", () => {
    const onAgentEvent = vi.fn();
    const { emit } = createSubscribedSessionHarness({
      runId: "run-ordinary-error",
      sessionKey: "test-session",
      onAgentEvent,
    });

    emitAssistantLifecycleErrorAndEnd({
      emit,
      errorMessage: "provider exploded",
    });

    expect(lifecycleEvents(onAgentEvent.mock.calls)).toContainEqual(
      expect.objectContaining({ data: expect.objectContaining({ phase: "error" }) }),
    );
  });
});