import { describe, expect, it, vi } from "vitest";
import {
  buildEmbeddedRunnerAssistant,
  createMockUsage,
  makeEmbeddedRunnerAttempt,
} from "../../test-helpers/embedded-agent-runner-e2e-fixtures.js";
import {
  continueAfterRepetitiveOutput,
  isRepetitiveAssistantTurn,
  isRepetitiveText,
  REPETITIVE_OUTPUT_RETRY_LIMIT,
  resolveRepetitiveOutputRetryInstruction,
} from "./repetitive-output-recovery.js";
import { resolveEmbeddedRunAttemptTerminalState } from "./terminal-outcome.js";
import { createEmbeddedRunTerminalRetryState } from "./terminal-retry-state.js";
import type { EmbeddedRunAttemptResult } from "./types.js";

// The reported incident: the whole visible answer was 251 "!" and the provider
// billed exactly 251 output tokens for it.
const REPEATED = "!".repeat(251);

function repetitiveAssistant(outputTokens = REPEATED.length) {
  return buildEmbeddedRunnerAssistant({
    api: "openai-completions",
    model: "kimi-k2.6",
    stopReason: "stop",
    content: [{ type: "text", text: REPEATED }],
    usage: createMockUsage(85062, outputTokens),
  });
}

function repetitiveAttempt(overrides: Partial<EmbeddedRunAttemptResult> = {}) {
  const assistant = repetitiveAssistant();
  return makeEmbeddedRunnerAttempt({
    assistantTexts: [REPEATED],
    lastAssistant: assistant,
    currentAttemptAssistant: assistant,
    replayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
    currentAttemptReplayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
    ...overrides,
  });
}

describe("isRepetitiveText", () => {
  it.each([
    { name: "one symbol repeated 251 times", text: REPEATED, expected: true },
    { name: "one symbol repeated with trailing newline", text: `${REPEATED}\n`, expected: true },
    { name: "100 repeated symbols", text: "=".repeat(100), expected: true },
    { name: "99 repeated symbols", text: "!".repeat(99), expected: false },
    {
      name: "two symbols alternating",
      text: "+-".repeat(125),
      expected: false,
    },
    {
      name: "a real answer that quotes the repetition",
      text: `${REPEATED}好的，我来处理。`,
      expected: false,
    },
    { name: "a normal Chinese answer", text: "钉钉群已成功创建！群成员 28 人。", expected: false },
    { name: "empty text", text: "", expected: false },
  ])("classifies $name", ({ text, expected }) => {
    expect(isRepetitiveText(text)).toBe(expected);
  });
});

describe("isRepetitiveAssistantTurn", () => {
  it("recognizes the incident turn", () => {
    expect(isRepetitiveAssistantTurn(repetitiveAttempt())).toBe(true);
  });

  it("accepts the shape when the provider reported no usage", () => {
    const assistant = repetitiveAssistant();
    delete (assistant as Partial<typeof assistant>).usage;
    expect(
      isRepetitiveAssistantTurn(
        repetitiveAttempt({ lastAssistant: assistant, currentAttemptAssistant: assistant }),
      ),
    ).toBe(true);
  });

  it("clears a tokenizer-merged run of punctuation", () => {
    // A separator line costs a few tokens, not one per character.
    const assistant = repetitiveAssistant(30);
    expect(
      isRepetitiveAssistantTurn(
        repetitiveAttempt({
          assistantTexts: ["-".repeat(120)],
          lastAssistant: assistant,
          currentAttemptAssistant: assistant,
        }),
      ),
    ).toBe(false);
  });

  it("clears a normal answer", () => {
    const answer = "钉钉群已成功创建！群成员 28 人。";
    const assistant = buildEmbeddedRunnerAssistant({
      stopReason: "stop",
      content: [{ type: "text", text: answer }],
      usage: createMockUsage(100, 18),
    });
    expect(
      isRepetitiveAssistantTurn(
        repetitiveAttempt({
          assistantTexts: [answer],
          lastAssistant: assistant,
          currentAttemptAssistant: assistant,
        }),
      ),
    ).toBe(false);
  });
});

describe("resolveRepetitiveOutputRetryInstruction", () => {
  it("continues a degenerate answer", () => {
    const instruction = resolveRepetitiveOutputRetryInstruction({
      aborted: false,
      timedOut: false,
      attempt: repetitiveAttempt(),
    });
    expect(instruction).toContain("long run of one repeated character");
    expect(instruction).toContain("produce the real user-visible answer");
  });

  // Annotated rather than `as const`: the literal type would make
  // `clientToolCalls` readonly, which the mutable attempt shape rejects.
  const blockedCases: {
    name: string;
    aborted: boolean;
    timedOut: boolean;
    overrides: Partial<EmbeddedRunAttemptResult>;
  }[] = [
    { name: "caller abort", aborted: true, timedOut: false, overrides: {} },
    { name: "timeout", aborted: false, timedOut: true, overrides: {} },
    {
      name: "failed prompt",
      aborted: false,
      timedOut: false,
      overrides: { terminal: { kind: "failed", source: "prompt", error: new Error("boom") } },
    },
    {
      name: "pending client tool",
      aborted: false,
      timedOut: false,
      overrides: { clientToolCalls: [{ name: "pending", params: {} }] },
    },
    { name: "yield", aborted: false, timedOut: false, overrides: { yieldDetected: true } },
    {
      name: "approval prompt",
      aborted: false,
      timedOut: false,
      overrides: { didSendDeterministicApprovalPrompt: true },
    },
    {
      name: "committed tool side effects",
      aborted: false,
      timedOut: false,
      overrides: {
        replayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
      },
    },
  ];
  it.each(blockedCases)("does not continue after a $name", ({ aborted, timedOut, overrides }) => {
    expect(
      resolveRepetitiveOutputRetryInstruction({
        aborted,
        timedOut,
        attempt: repetitiveAttempt(overrides),
      }),
    ).toBeNull();
  });

  it("does not continue a normal answer", () => {
    const answer = "钉钉群已成功创建！群成员 28 人。";
    const assistant = buildEmbeddedRunnerAssistant({
      stopReason: "stop",
      content: [{ type: "text", text: answer }],
      usage: createMockUsage(100, 18),
    });
    expect(
      resolveRepetitiveOutputRetryInstruction({
        aborted: false,
        timedOut: false,
        attempt: repetitiveAttempt({
          assistantTexts: [answer],
          lastAssistant: assistant,
          currentAttemptAssistant: assistant,
        }),
      }),
    ).toBeNull();
  });
});

describe("continueAfterRepetitiveOutput", () => {
  function continuationInput(attempt = repetitiveAttempt()) {
    return {
      runParams: { runId: "run:repetitive", sessionId: "session:repetitive" },
      attempt,
      retryState: createEmbeddedRunTerminalRetryState(),
      terminalState: resolveEmbeddedRunAttemptTerminalState({
        attempt,
        assistant: attempt.currentAttemptAssistant ?? attempt.lastAssistant,
      }),
      activeErrorContext: { provider: "lobsterai-server", model: "kimi-k2.6" },
      activateInternalPrompt: vi.fn(),
    };
  }

  it("arms a bounded continuation and then yields to incomplete-turn resolution", () => {
    const input = continuationInput();

    for (let attempt = 1; attempt <= REPETITIVE_OUTPUT_RETRY_LIMIT; attempt += 1) {
      expect(continueAfterRepetitiveOutput(input)).toBe(true);
      expect(input.retryState.repetitiveOutputAttempts).toBe(attempt);
    }
    expect(continueAfterRepetitiveOutput(input)).toBe(false);
    expect(input.retryState.repetitiveOutputAttempts).toBe(REPETITIVE_OUTPUT_RETRY_LIMIT);
    expect(input.activateInternalPrompt).toHaveBeenCalledTimes(REPETITIVE_OUTPUT_RETRY_LIMIT);
    expect(input.activateInternalPrompt).toHaveBeenCalledWith(
      expect.stringContaining("long run of one repeated character"),
    );
  });

  it.each([
    {
      name: "external abort",
      overrides: { terminal: { kind: "aborted", source: "external" } },
    },
    {
      name: "failed prompt",
      overrides: { terminal: { kind: "failed", source: "prompt", error: new Error("boom") } },
    },
  ] as const)("does not arm a continuation after an $name", ({ overrides }) => {
    const input = continuationInput(repetitiveAttempt(overrides));

    expect(continueAfterRepetitiveOutput(input)).toBe(false);
    expect(input.retryState.repetitiveOutputAttempts).toBe(0);
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
  });
});