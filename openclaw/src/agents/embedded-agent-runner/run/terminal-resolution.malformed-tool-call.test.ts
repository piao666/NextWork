import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildEmbeddedRunnerAssistant,
  makeEmbeddedRunnerAttempt,
} from "../../test-helpers/embedded-agent-runner-e2e-fixtures.js";
import { createEmbeddedRunContextRecoveryState } from "./context-recovery-state.js";
import { resolveEmbeddedRunAttemptTerminalState } from "./terminal-outcome.js";
import {
  resolveEmbeddedRunTerminal,
  resolveSettledTurnFinalizationRequest,
} from "./terminal-resolution.js";
import { createEmbeddedRunTerminalRetryState } from "./terminal-retry-state.js";

vi.mock("./auth-profile-success.js", () => ({
  markEmbeddedRunAuthProfileSuccess: vi.fn(),
  reportEmbeddedRunSuccessfulAuthBinding: vi.fn(),
}));

const SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION =
  "The previous assistant turn completed its tool calls but did not produce a user-visible answer. No further tool calls are possible in this reply, so do not announce a next action, promise to retry later, or describe what you are about to do — nothing after this message will run. If the task is finished, state the result. If it is not finished, say plainly what is still missing or failed and why; a short, honest failure report is the correct answer here.";

type TerminalInput = Parameters<typeof resolveEmbeddedRunTerminal>[0];
type Assistant = ReturnType<typeof buildEmbeddedRunnerAssistant>;

function malformedToolCallAssistant(overrides: Partial<Assistant> = {}): Assistant {
  return buildEmbeddedRunnerAssistant({
    api: "openai-completions",
    stopReason: "error",
    errorMessage: "Provider returned an incomplete or malformed tool call",
    content: [{ type: "thinking", thinking: "Update the report section next." }],
    diagnostics: [
      {
        type: "malformed_tool_call_arguments",
        timestamp: 1,
        details: {
          toolCallCount: 1,
          reason: "invalid_arguments",
          parseError: "unexpected_token",
        },
      },
    ],
    ...overrides,
  });
}

// The reported run: seven committed tools, then a rejected edit call with only reasoning left.
function makeTerminalInput(
  assistant: Assistant,
  overrides: Partial<TerminalInput> = {},
): TerminalInput {
  const attempt = makeEmbeddedRunnerAttempt({
    assistantTexts: [],
    lastAssistant: assistant,
    currentAttemptAssistant: assistant,
    toolMetas: ["decision_evaluate", "write", "edit", "edit", "exec", "write", "exec"].map(
      (toolName) => ({ toolName, replaySafe: false }),
    ),
    replayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
    currentAttemptReplayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
  });
  const profileStore = { version: 1, profiles: {} } as never;
  return {
    runParams: {
      sessionId: "session:malformed-tool-call",
      sessionKey: "agent:main:malformed-tool-call",
      runId: "run:malformed-tool-call",
      agentDir: "/tmp/openclaw-malformed-tool-call",
      workspaceDir: "/tmp/openclaw-malformed-tool-call",
    } as TerminalInput["runParams"],
    retryState: createEmbeddedRunTerminalRetryState(),
    attempt,
    attemptAssistant: assistant,
    activeErrorContext: { provider: "lobsterai-server", model: "deepseek-flash" },
    modelApi: "openai-completions",
    executionContract: undefined,
    terminalState: resolveEmbeddedRunAttemptTerminalState({ attempt, assistant }),
    payloadsWithToolMedia: [],
    recoveredFinalAssistantPayloadsAfterPromptTimeout: undefined,
    finalAssistantVisibleText: undefined,
    finalAssistantRawText: undefined,
    agentMeta: {} as never,
    attemptToolSummary: undefined,
    failureSignal: undefined,
    maxReasoningOnlyRetryAttempts: 2,
    maxEmptyResponseRetryAttempts: 1,
    attemptCompactionCount: 0,
    replayState: { hadPotentialSideEffects: true, replayInvalid: true },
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
    modelId: "deepseek-flash",
    modelTransportId: "deepseek-flash",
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
    reportedModelRef: { provider: "lobsterai-server", model: "deepseek-flash" },
    traceAttempts: [],
    traceAttemptUsesFallback: () => false,
    thinkLevel: "high",
    contextRecoveryState: createEmbeddedRunContextRecoveryState(),
    ...overrides,
  };
}

describe("terminal resolution for a rejected provider tool call", () => {
  beforeEach(() => vi.clearAllMocks());

  it("continues a side-effecting turn after the provider's tool call is rejected", async () => {
    const input = makeTerminalInput(malformedToolCallAssistant());

    await expect(resolveEmbeddedRunTerminal(input)).resolves.toEqual({ action: "retry" });
    expect(input.activateInternalPrompt).toHaveBeenCalledWith(
      expect.stringContaining("rejected before it ran"),
    );
    expect(input.retryState.malformedToolCallAttempts).toBe(1);
    expect(input.setSuppressNextUserMessagePersistence).not.toHaveBeenCalled();
  });

  it("continues when the transport surfaced the rejection as text only", async () => {
    const input = makeTerminalInput(
      malformedToolCallAssistant({
        diagnostics: undefined,
        errorMessage: "Provider completed tool call with malformed JSON arguments",
      }),
    );

    await expect(resolveEmbeddedRunTerminal(input)).resolves.toEqual({ action: "retry" });
    expect(input.retryState.malformedToolCallAttempts).toBe(1);
  });

  it("surfaces the incomplete-turn error once continuations are exhausted", async () => {
    const retryState = createEmbeddedRunTerminalRetryState();
    retryState.malformedToolCallAttempts = 2;
    const input = makeTerminalInput(malformedToolCallAssistant(), { retryState });

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    if (resolved.action !== "complete") {
      return;
    }
    expect(resolved.result.payloads?.[0]?.text).toContain(
      "some tool actions may have already been executed",
    );
    expect(resolved.result.meta.error?.kind).toBe("incomplete_turn");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(retryState.malformedToolCallAttempts).toBe(2);
  });

  it("does not continue after isolated finalization was attempted", async () => {
    const input = makeTerminalInput(malformedToolCallAssistant(), {
      settledTurnFinalizationOutcome: "failed",
    });

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
  });

  it("keeps other provider errors on the incomplete-turn path", async () => {
    const input = makeTerminalInput(
      malformedToolCallAssistant({
        diagnostics: undefined,
        errorMessage: "500 Internal Server Error",
      }),
    );

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(input.retryState.malformedToolCallAttempts).toBe(0);
  });

  it("does not request isolated finalization for a rejected tool call", () => {
    const toolUseAssistant = buildEmbeddedRunnerAssistant({
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "tool-1", name: "write", arguments: {} }],
    });
    const request = (assistant: Assistant) => {
      const attempt = makeEmbeddedRunnerAttempt({
        assistantTexts: [],
        lastAssistant: assistant,
        currentAttemptAssistant: assistant,
        messagesSnapshot: [
          { role: "user", content: "Update the report", timestamp: 1 },
          toolUseAssistant,
          {
            role: "toolResult",
            toolCallId: "tool-1",
            toolName: "write",
            content: [{ type: "text", text: "Wrote note.txt" }],
            isError: false,
            timestamp: 2,
          },
          assistant,
        ],
        toolMetas: [{ toolName: "write", toolCallId: "tool-1", replaySafe: false }],
        itemLifecycle: { startedCount: 1, completedCount: 1, activeCount: 0 },
        replayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
        currentAttemptReplayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
      });
      return resolveSettledTurnFinalizationRequest({
        runParams: { sessionId: "session:malformed", runId: "run:malformed" } as never,
        attempt,
        activeErrorContext: { provider: "openai", model: "gpt-5.6-luna" },
        modelApi: "openai-responses",
        executionContract: undefined,
        payloadsWithToolMedia: [],
        hasTerminalToolPresentation: false,
        terminalState: resolveEmbeddedRunAttemptTerminalState({ attempt, assistant }),
        settledTurnFinalizationAvailable: true,
      });
    };

    // A final-answer pass would drop the action the model was still taking; the
    // rejected call resumes through the malformed-call continuation instead.
    expect(request(malformedToolCallAssistant())).toBeNull();
    expect(
      request(
        buildEmbeddedRunnerAssistant({ stopReason: "stop", content: [{ type: "text", text: "" }] }),
      ),
    ).toBe(SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION);
  });
});
