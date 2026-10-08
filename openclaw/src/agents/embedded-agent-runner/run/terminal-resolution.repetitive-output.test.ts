import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMockUsage,
  makeEmbeddedRunnerAttempt,
} from "../../test-helpers/embedded-agent-runner-e2e-fixtures.js";
import { createEmbeddedRunContextRecoveryState } from "./context-recovery-state.js";
import { resolveEmbeddedRunAttemptTerminalState } from "./terminal-outcome.js";
import { resolveEmbeddedRunTerminal } from "./terminal-resolution.js";
import { createEmbeddedRunTerminalRetryState } from "./terminal-retry-state.js";

vi.mock("./auth-profile-success.js", () => ({
  markEmbeddedRunAuthProfileSuccess: vi.fn(),
  reportEmbeddedRunSuccessfulAuthBinding: vi.fn(),
}));

// The reported incident: a 251-character answer that was nothing but "!".
const REPEATED = "!".repeat(251);
const INCOMPLETE_TURN_TEXT = "⚠️ Agent couldn't generate a response. Please try again.";

type TerminalInput = Parameters<typeof resolveEmbeddedRunTerminal>[0];

function repetitiveAssistant() {
  return {
    role: "assistant" as const,
    api: "openai-completions",
    provider: "lobsterai-server",
    model: "kimi-k2.6",
    stopReason: "stop" as const,
    timestamp: 1,
    content: [{ type: "text" as const, text: REPEATED }],
    usage: createMockUsage(85062, REPEATED.length),
  };
}

function makeTerminalInput(
  assistantTexts: string[],
  overrides: Partial<TerminalInput> = {},
): TerminalInput {
  const assistant = repetitiveAssistant();
  const attempt = makeEmbeddedRunnerAttempt({
    assistantTexts,
    lastAssistant: assistant,
    currentAttemptAssistant: assistant,
    replayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
    currentAttemptReplayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
  });
  const profileStore = { version: 1, profiles: {} } as never;
  return {
    runParams: {
      sessionId: "session:repetitive",
      sessionKey: "agent:main:repetitive",
      runId: "run:repetitive",
      agentDir: "/tmp/openclaw-repetitive",
      workspaceDir: "/tmp/openclaw-repetitive",
    } as TerminalInput["runParams"],
    retryState: createEmbeddedRunTerminalRetryState(),
    attempt,
    attemptAssistant: assistant,
    activeErrorContext: { provider: "lobsterai-server", model: "kimi-k2.6" },
    modelApi: "openai-completions",
    executionContract: undefined,
    terminalState: resolveEmbeddedRunAttemptTerminalState({ attempt, assistant }),
    payloadsWithToolMedia: [{ text: assistantTexts.join("\n\n") }],
    recoveredFinalAssistantPayloadsAfterPromptTimeout: undefined,
    finalAssistantVisibleText: assistantTexts.join("\n\n"),
    finalAssistantRawText: assistantTexts.join("\n\n"),
    agentMeta: {} as never,
    attemptToolSummary: undefined,
    failureSignal: undefined,
    maxReasoningOnlyRetryAttempts: 2,
    maxEmptyResponseRetryAttempts: 1,
    attemptCompactionCount: 0,
    replayState: { hadPotentialSideEffects: false, replayInvalid: false },
    activePromptPersisted: true,
    activateInternalPrompt: vi.fn(),
    setSuppressNextUserMessagePersistence: vi.fn(),
    armPostCompactionGuard: vi.fn(),
    readTerminalToolPresentation: () => undefined,
    resolveReplayInvalid: () => false,
    setTerminalLifecycleMeta: vi.fn(),
    maybeMarkAuthProfileFailure: vi.fn(async () => undefined),
    assistantProfileFailureReason: null,
    startedAtMs: Date.now(),
    provider: "lobsterai-server",
    modelId: "kimi-k2.6",
    modelTransportId: "kimi-k2.6",
    modelTransportApi: "openai-completions",
    requestTransportOverrides: "none",
    authProfileId: undefined,
    profileFailureStore: profileStore,
    attemptAuthProfileStore: profileStore,
    apiKeyInfo: null,
    agentHarnessId: "builtin-openclaw",
    settledTurnFinalizationOutcome: "not-attempted",
    pluginHarnessOwnsTransport: false,
    pluginHarnessOwnsAuthBootstrap: false,
    reportedModelRef: { provider: "lobsterai-server", model: "kimi-k2.6" },
    traceAttempts: [],
    traceAttemptUsesFallback: () => false,
    thinkLevel: "low",
    contextRecoveryState: createEmbeddedRunContextRecoveryState(),
    ...overrides,
  };
}

describe("terminal resolution for a degenerate repetitive answer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("continues a turn whose whole answer was one repeated character", async () => {
    const input = makeTerminalInput([REPEATED]);

    await expect(resolveEmbeddedRunTerminal(input)).resolves.toEqual({ action: "retry" });
    expect(input.activateInternalPrompt).toHaveBeenCalledWith(
      expect.stringContaining("long run of one repeated character"),
    );
    expect(input.retryState.repetitiveOutputAttempts).toBe(1);
  });

  it("replaces the repetition with the incomplete-turn notice once exhausted", async () => {
    const retryState = createEmbeddedRunTerminalRetryState();
    retryState.repetitiveOutputAttempts = 1;
    const input = makeTerminalInput([REPEATED], { retryState });

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    if (resolved.action !== "complete") {
      return;
    }
    expect(resolved.result.payloads?.[0]?.text).toBe(INCOMPLETE_TURN_TEXT);
    expect(resolved.result.payloads?.[0]?.text).not.toContain("!");
    expect(resolved.result.meta.error?.kind).toBe("incomplete_turn");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(retryState.repetitiveOutputAttempts).toBe(1);
  });

  it("leaves a normal answer alone", async () => {
    const answer = "钉钉群已成功创建！群成员 28 人（已排除通讯录中未找到的 2 人）。";
    const input = makeTerminalInput([answer]);

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    if (resolved.action !== "complete") {
      return;
    }
    expect(resolved.result.payloads?.[0]?.text).toBe(answer);
    expect(resolved.result.meta.error).toBeUndefined();
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(input.retryState.repetitiveOutputAttempts).toBe(0);
  });
});