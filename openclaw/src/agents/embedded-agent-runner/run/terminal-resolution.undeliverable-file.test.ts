import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

type TerminalInput = Parameters<typeof resolveEmbeddedRunTerminal>[0];

let tempDir: string;

function linkTo(file: string): string {
  return pathToFileURL(file).href;
}

function makeTerminalInput(answer: string, overrides: Partial<TerminalInput> = {}): TerminalInput {
  const assistant = {
    role: "assistant" as const,
    api: "openai-completions",
    provider: "lobsterai-server",
    model: "qwen3.6-plus",
    stopReason: "stop" as const,
    timestamp: 1,
    content: [{ type: "text" as const, text: answer }],
    usage: createMockUsage(23074, 1244),
  };
  const attempt = makeEmbeddedRunnerAttempt({
    assistantTexts: [answer],
    lastAssistant: assistant,
    currentAttemptAssistant: assistant,
    replayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
    currentAttemptReplayMetadata: { hadPotentialSideEffects: false, replaySafe: true },
  });
  const profileStore = { version: 1, profiles: {} } as never;
  return {
    runParams: {
      sessionId: "session:undeliverable-file",
      sessionKey: "agent:main:undeliverable-file",
      runId: "run:undeliverable-file",
      agentDir: tempDir,
      workspaceDir: tempDir,
    } as TerminalInput["runParams"],
    retryState: createEmbeddedRunTerminalRetryState(),
    attempt,
    attemptAssistant: assistant,
    activeErrorContext: { provider: "lobsterai-server", model: "qwen3.6-plus" },
    modelApi: "openai-completions",
    executionContract: undefined,
    terminalState: resolveEmbeddedRunAttemptTerminalState({ attempt, assistant }),
    payloadsWithToolMedia: [{ text: answer }],
    recoveredFinalAssistantPayloadsAfterPromptTimeout: undefined,
    finalAssistantVisibleText: answer,
    finalAssistantRawText: answer,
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
    modelId: "qwen3.6-plus",
    modelTransportId: "qwen3.6-plus",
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
    reportedModelRef: { provider: "lobsterai-server", model: "qwen3.6-plus" },
    traceAttempts: [],
    traceAttemptUsesFallback: () => false,
    thinkLevel: "medium",
    contextRecoveryState: createEmbeddedRunContextRecoveryState(),
    ...overrides,
  };
}

async function repairedPromptOf(input: TerminalInput): Promise<string> {
  const resolved = await resolveEmbeddedRunTerminal(input);
  if (resolved.action !== "retry") {
    throw new Error(`expected a repair retry, resolved ${resolved.action}`);
  }
  expect(input.activateInternalPrompt).toHaveBeenCalledTimes(1);
  return vi.mocked(input.activateInternalPrompt).mock.calls[0]?.[0] ?? "";
}

describe("terminal resolution for a reply that offers a file the user cannot open", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    tempDir = await mkdtemp(path.join(tmpdir(), "undeliverable-file-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  // Session 33559194: the model wrote a poem, never called a write tool, and
  // still attached a MEDIA line plus a file link for a file that was never created.
  it("repairs a reply whose MEDIA line and file link point at a file that was never written", async () => {
    const absent = path.join(tempDir, "静候春归藏字诗.md");
    const answer = [
      `MEDIA:${absent}`,
      "",
      "风停静院夜初长，",
      "",
      `[静候春归藏字诗.md](${linkTo(absent)})`,
    ].join("\n");

    const input = makeTerminalInput(answer);
    const prompt = await repairedPromptOf(input);

    expect(prompt).toContain(absent);
    expect(input.retryState.undeliverableFileRepairAttempts).toBe(1);
  });

  it("repairs a reply that offers the file through a markdown link alone", async () => {
    const absent = path.join(tempDir, "plan.md");
    const input = makeTerminalInput(`这是方案：[plan.md](${linkTo(absent)})`);

    expect(await repairedPromptOf(input)).toContain(absent);
    expect(input.retryState.undeliverableFileRepairAttempts).toBe(1);
  });

  it("leaves a reply alone when every offered file exists", async () => {
    const existing = path.join(tempDir, "report.md");
    await writeFile(existing, "done");
    const answer = `报告已生成。\n\n[report.md](${linkTo(existing)})`;
    const input = makeTerminalInput(answer);

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(input.retryState.undeliverableFileRepairAttempts).toBe(0);
  });

  // Regression guard for drive-letter hosts: decoding the href through
  // `URL.pathname` yields "/C:/..." there, which `stat` can never open, so every
  // reply carrying a real file link would be sent back for repair.
  it("maps a file:// href to a real path on the current host before checking it", async () => {
    const existing = path.join(tempDir, "方案.docx");
    await writeFile(existing, "doc");
    const input = makeTerminalInput(
      `MEDIA:${existing}\n\n方案见下。\n\n[方案.docx](${linkTo(existing)})`,
    );

    await expect(resolveEmbeddedRunTerminal(input)).resolves.toMatchObject({ action: "complete" });
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
  });

  it("repairs a reply whose link points at a directory rather than a file", async () => {
    const directory = path.join(tempDir, "out");
    await mkdir(directory);
    const input = makeTerminalInput(`见 [out](${linkTo(directory)})`);

    expect(await repairedPromptOf(input)).toContain(directory);
  });

  it("accepts the reply once the single repair attempt is used up", async () => {
    const absent = path.join(tempDir, "still-missing.md");
    const retryState = createEmbeddedRunTerminalRetryState();
    retryState.undeliverableFileRepairAttempts = 1;
    const answer = `[still-missing.md](${linkTo(absent)})`;
    const input = makeTerminalInput(answer, { retryState });

    const resolved = await resolveEmbeddedRunTerminal(input);

    expect(resolved.action).toBe("complete");
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
    expect(retryState.undeliverableFileRepairAttempts).toBe(1);
  });

  it("does not inspect files when the reply offers none", async () => {
    const input = makeTerminalInput("藏字诗如下：风停静院夜初长。");

    await expect(resolveEmbeddedRunTerminal(input)).resolves.toMatchObject({ action: "complete" });
    expect(input.activateInternalPrompt).not.toHaveBeenCalled();
  });

  it("lists every missing file in one repair prompt", async () => {
    const first = path.join(tempDir, "a.md");
    const second = path.join(tempDir, "b.md");
    const answer = `[a](${linkTo(first)})\n[b](${linkTo(second)})`;
    const input = makeTerminalInput(answer);

    const prompt = await repairedPromptOf(input);

    expect(prompt).toContain(first);
    expect(prompt).toContain(second);
    expect(input.retryState.undeliverableFileRepairAttempts).toBe(1);
  });
});
