/** Owns side-effect-sensitive retry and silent-reply recovery policy. */
import { isReplayUnsafeAssistantError } from "../../../llm/utils/retry.js";
import { hasAcceptedSessionSpawn } from "../../accepted-session-spawn.js";
import { hasOnlyAssistantReasoningContent } from "../../replay-turn-classification.js";
import { TOOL_FAILURE_INSTRUCTION } from "../../tool-outcome-instructions.js";
import {
  hasCommittedMessagingToolDeliveryEvidence,
  hasCompletedMessagingToolDeliveryEvidence,
  hasMessagingToolDeliveryEvidence,
} from "../delivery-evidence.js";
import { isZeroUsageEmptyStopAssistantTurn } from "../empty-assistant-turn.js";
import {
  hasAsyncActivity,
  hasAttemptTerminalState,
  isCurrentAttemptReplaySafe,
} from "./attempt-terminal-evidence.js";
import {
  hasOnlySilentAssistantReply,
  hasPositiveOutputTokenUsage,
  isEmptyResponseAssistantTurn,
  isNonVisibleAssistantTurnEligibleForSilentReply,
  isOllamaIncompleteTurnProvider,
  isReasoningOnlyAssistantTurn,
  isUnsignedThinkingOnlyAssistantTurn,
  joinAssistantTexts,
  shouldApplyNonVisibleTurnRetryGuard,
  type IncompleteTurnAttempt,
} from "./incomplete-turn-classification.js";
import { isMalformedToolCallAssistantTurn } from "./malformed-tool-call-recovery.js";
import type { EmbeddedRunAttemptResult } from "./types.js";

// Allow one immediate continuation plus one follow-up continuation before
// surfacing the existing incomplete-turn error path.
export const DEFAULT_REASONING_ONLY_RETRY_LIMIT = 2;
export const DEFAULT_EMPTY_RESPONSE_RETRY_LIMIT = 1;
const REASONING_ONLY_RETRY_INSTRUCTION =
  "The previous assistant turn recorded reasoning but did not produce a user-visible answer. Continue from that partial turn and produce the visible answer now. Do not restate the reasoning or restart from scratch.";
const EMPTY_RESPONSE_RETRY_INSTRUCTION =
  "The previous attempt did not produce a user-visible answer. Continue from the current state and produce the visible answer now. Do not restart from scratch.";
// Tools are disabled for this reply, so an answer that narrates a next action
// ("let me try opening ... instead") can never be acted on: nothing after this
// message runs. Weak models used to emit exactly that after a stalled turn,
// which reads as a promise to the user while the task is in fact abandoned.
// Ask for a result or an honest failure report instead of a plan.
const SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION =
  "The previous assistant turn completed its tool calls but did not produce a user-visible answer. No further tool calls are possible in this reply, so do not announce a next action, promise to retry later, or describe what you are about to do — nothing after this message will run. If the task is finished, state the result. If it is not finished, say plainly what is still missing or failed and why; a short, honest failure report is the correct answer here.";

export function shouldRetrySilentErrorAssistantTurn(params: {
  attempt: Pick<
    EmbeddedRunAttemptResult,
    | "assistantTexts"
    | "clientToolCalls"
    | "yieldDetected"
    | "didSendDeterministicApprovalPrompt"
    | "heartbeatToolResponse"
    | "lastToolError"
    | "toolMediaUrls"
    | "toolAudioAsVoice"
    | "toolTrustedLocalMedia"
    | "didDeliverSourceReplyViaMessageTool"
    | "messagingToolSourceReplyPayloads"
    | "replayMetadata"
    | "currentAttemptReplayMetadata"
  >;
  assistant: EmbeddedRunAttemptResult["lastAssistant"] | null | undefined;
}): boolean {
  if (joinAssistantTexts(params.attempt.assistantTexts).length > 0) {
    return false;
  }
  if (hasAttemptTerminalState(params.attempt)) {
    return false;
  }
  // Current-attempt evidence avoids blocking on prior committed effects; older
  // harnesses retain the cumulative, fail-closed behavior.
  if (!isCurrentAttemptReplaySafe(params.attempt)) {
    return false;
  }

  const assistant = params.assistant;
  if (!assistant || assistant.stopReason !== "error" || isReplayUnsafeAssistantError(assistant)) {
    return false;
  }

  const content = (assistant as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return false;
  }
  if (content.length === 0) {
    return !hasPositiveOutputTokenUsage(assistant);
  }

  return hasOnlyAssistantReasoningContent(assistant);
}

/**
 * Side effects that still block a visible-answer continuation even though it
 * never replays the prompt. Committed messaging delivery and started async
 * tools both mean the turn already produced user-visible effects of its own, so
 * asking for a fresh visible answer on top of them risks a duplicate reply.
 * Tool-level replay-unsafe effects are deliberately absent: they only make a
 * prompt replay unsafe, which a continuation never performs.
 */
function hasContinuationBlockingSideEffects(attempt: IncompleteTurnAttempt): boolean {
  return (
    hasMessagingToolDeliveryEvidence(attempt) ||
    (attempt.toolMetas ?? []).some((tool) => tool.asyncStarted === true)
  );
}

function shouldSkipNonVisibleTurnRetry(params: {
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
  /**
   * Tolerates committed side effects from earlier tool calls in the same turn.
   * Only callers that never replay the prompt may set this: reply-optional
   * silent classification (cron without a delivery route) and the
   * visible-answer continuations, which append an internal control prompt to
   * the live transcript through `activateInternalPrompt` instead of resending
   * the user request. Prompt-replaying retries (`shouldRetryMissingAssistantTurn`)
   * must never set it.
   */
  tolerateSideEffects?: boolean;
}): boolean {
  return Boolean(
    params.aborted ||
    params.timedOut ||
    params.attempt.terminal.kind === "failed" ||
    params.attempt.clientToolCalls ||
    params.attempt.yieldDetected ||
    params.attempt.didSendDeterministicApprovalPrompt ||
    params.attempt.lastToolError ||
    hasAcceptedSessionSpawn(params.attempt.acceptedSessionSpawns) ||
    (params.tolerateSideEffects !== true && params.attempt.replayMetadata.hadPotentialSideEffects),
  );
}

/** Allows configured silent handling for replay-safe empty, reasoning-only, or explicit silent turns. */
export function shouldTreatEmptyAssistantReplyAsSilent(params: {
  allowEmptyAssistantReplyAsSilent?: boolean;
  onlyExplicitSilentReply?: boolean;
  terminalReplyExpectation?: "required" | "optional";
  payloadCount: number;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): boolean {
  // "optional" is the run consumer's declaration that no user-facing reply is
  // owed (e.g. cron without a delivery route). Silence after side-effecting
  // tools is intentional there; retry is replay-unsafe, so erroring would mark
  // successful tool-only runs as failures.
  const terminalReplyOptional = params.terminalReplyExpectation === "optional";
  if (
    !params.allowEmptyAssistantReplyAsSilent ||
    shouldSkipNonVisibleTurnRetry({ ...params, tolerateSideEffects: terminalReplyOptional })
  ) {
    return false;
  }
  if (hasCommittedMessagingToolDeliveryEvidence(params.attempt)) {
    return false;
  }
  const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant;
  if (
    params.payloadCount === 0 &&
    assistant?.stopReason !== "error" &&
    hasOnlySilentAssistantReply(params.attempt.assistantTexts)
  ) {
    return true;
  }
  // A visible turn owes a reply unless the model explicitly chose NO_REPLY.
  // Bare empty and reasoning-only stops are provider failures, even when the
  // conversation policy permits deliberate silence.
  if (params.onlyExplicitSilentReply || !terminalReplyOptional) {
    return false;
  }
  return isNonVisibleAssistantTurnEligibleForSilentReply({
    payloadCount: params.payloadCount,
    attempt: params.attempt,
  });
}

/**
 * Builds the retry instruction for reasoning-only turns that consumed provider
 * output budget but produced no visible assistant text.
 */
export function resolveReasoningOnlyRetryInstruction(params: {
  provider?: string;
  modelId?: string;
  modelApi?: string;
  executionContract?: string;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  // A reasoning-only continuation appends an internal control prompt to the
  // existing transcript; it never resends the user request or re-runs settled
  // tools, so committed tool side effects from earlier in the turn are not a
  // reason to skip it. This mirrors continueAfterMalformedToolCall, which
  // continues after side effects for the same reason. Without it an agent that
  // ran only read-only tools and then answered with reasoning alone (no visible
  // text, no tool call) was denied the retry and the user got the incomplete-turn
  // error even though a continuation would have recovered it.
  if (shouldSkipNonVisibleTurnRetry({ ...params, tolerateSideEffects: true })) {
    return null;
  }
  if (hasContinuationBlockingSideEffects(params.attempt)) {
    return null;
  }

  if (
    !shouldApplyNonVisibleTurnRetryGuard({
      provider: params.provider,
      modelId: params.modelId,
      modelApi: params.modelApi,
      executionContract: params.executionContract,
    })
  ) {
    return null;
  }

  const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant;
  if (joinAssistantTexts(params.attempt.assistantTexts).length > 0) {
    return null;
  }
  if (assistant?.stopReason === "error") {
    return null;
  }
  if (!isReasoningOnlyAssistantTurn(assistant) && !isUnsignedThinkingOnlyAssistantTurn(assistant)) {
    return null;
  }

  return REASONING_ONLY_RETRY_INSTRUCTION;
}

type SettledToolCall = { id: string | null; name: string | null };
type SettledToolResult = { toolCallId?: unknown; toolName?: unknown; isError?: unknown };

function readSettledToolCalls(
  message: EmbeddedRunAttemptResult["currentAttemptAssistant"] | null | undefined,
): SettledToolCall[] {
  if (!Array.isArray(message?.content)) {
    return [];
  }
  return message.content.flatMap((item) => {
    const block = item as { type?: unknown; id?: unknown; name?: unknown } | null;
    return block?.type === "toolCall"
      ? [
          {
            id: typeof block.id === "string" ? block.id : null,
            name: typeof block.name === "string" ? block.name : null,
          },
        ]
      : [];
  });
}

/** Proves settlement and intentional termination for the exact current-turn tool-call batch. */
export function resolveSettledToolBatchEvidence(attempt: IncompleteTurnAttempt) {
  const snapshot = attempt.messagesSnapshot ?? [];
  const latestUserIndex = snapshot.findLastIndex((message) => message.role === "user");
  let assistant = attempt.currentAttemptAssistant;
  let assistantIndex = assistant ? snapshot.indexOf(assistant) : -1;
  if (assistantIndex <= latestUserIndex || readSettledToolCalls(assistant).length === 0) {
    assistantIndex = snapshot.findLastIndex(
      (message, index) =>
        index > latestUserIndex &&
        message.role === "assistant" &&
        readSettledToolCalls(message).length > 0,
    );
    const candidate = assistantIndex >= 0 ? snapshot[assistantIndex] : undefined;
    assistant = candidate?.role === "assistant" ? candidate : undefined;
  }
  const requestedToolCalls = readSettledToolCalls(assistant);
  // Results must follow their owning assistant; session-wide reused ids cannot settle a new turn.
  const settledToolResults = new Map(
    (assistantIndex >= 0 ? snapshot.slice(assistantIndex + 1) : []).flatMap((message) => {
      const { toolCallId, toolName, isError } = message as SettledToolResult;
      return message.role === "toolResult" &&
        typeof toolCallId === "string" &&
        typeof toolName === "string"
        ? [[toolCallId, { toolName, isError: isError === true }] as const]
        : [];
    }),
  );
  // Transcript proof: every call in the batch has its result persisted. Nested
  // code-mode work (exec status "waiting") keeps lifecycle items active while
  // the outer result is already recorded, so this is the weaker of the two.
  const allToolCallsRecorded =
    requestedToolCalls.length > 0 &&
    requestedToolCalls.every(
      ({ id, name }) =>
        id !== null && name !== null && settledToolResults.get(id)?.toolName === name,
    );
  const allToolsProvenSettled =
    allToolCallsRecorded &&
    attempt.itemLifecycle.startedCount > 0 &&
    attempt.itemLifecycle.completedCount === attempt.itemLifecycle.startedCount &&
    attempt.itemLifecycle.activeCount === 0;
  // Producer-recorded fact from the tool completion handler: one of this batch's
  // exec results parked a Code Mode run, which is the only legitimate reason a
  // fully recorded batch still shows active lifecycle items.
  const parkedCodeModeRun =
    allToolCallsRecorded &&
    requestedToolCalls.some(({ id }) =>
      attempt.toolMetas.some(
        (entry) => entry.toolCallId === id && entry.codeModeSuspended === true,
      ),
    );
  const failedToolNames = new Set(
    requestedToolCalls.flatMap(({ id, name }) =>
      id !== null && name !== null && settledToolResults.get(id)?.isError === true ? [name] : [],
    ),
  );
  const intentionalTermination =
    allToolsProvenSettled &&
    assistant?.stopReason === "toolUse" &&
    failedToolNames.size === 0 &&
    !attempt.lastToolError &&
    !hasAsyncActivity(attempt.toolMetas) &&
    requestedToolCalls.every(({ id, name }) => {
      const metadata = attempt.toolMetas.findLast(
        (entry) => entry.toolCallId === id && entry.toolName === name,
      );
      return metadata?.terminate === true && metadata.isError !== true;
    });
  return {
    assistant,
    allToolCallsRecorded,
    allToolsProvenSettled,
    parkedCodeModeRun,
    failedToolNames,
    intentionalTermination,
  };
}

/** Builds one fresh continuation after settled tools ended without a visible final answer. */
export function resolveSettledToolTerminalContinuationInstruction(params: {
  provider?: string;
  modelId?: string;
  modelApi?: string;
  executionContract?: string;
  allowEmptyStopContinuation?: boolean;
  payloadCount: number;
  hasTerminalToolPresentation?: boolean;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  const { attempt } = params;
  const { assistant, allToolsProvenSettled, failedToolNames, intentionalTermination } =
    resolveSettledToolBatchEvidence(attempt);
  const terminal = attempt.terminal;
  const idlePromptTimeout =
    terminal.kind === "timeout" &&
    terminal.phase === "prompt" &&
    terminal.source === "idle" &&
    attempt.currentAttemptReplayMetadata?.hadPotentialSideEffects === true;
  const emptyStopAfterSettledTools = Boolean(
    params.allowEmptyStopContinuation &&
    attempt.currentAttemptAssistant?.stopReason === "stop" &&
    attempt.toolMetas.length > 0 &&
    attempt.toolMetas.every((tool) => tool.isError !== true && tool.asyncStarted !== true) &&
    attempt.itemLifecycle.startedCount > 0 &&
    attempt.itemLifecycle.completedCount === attempt.itemLifecycle.startedCount &&
    attempt.itemLifecycle.activeCount === 0 &&
    !hasAcceptedSessionSpawn(attempt.acceptedSessionSpawns) &&
    isEmptyResponseAssistantTurn({
      payloadCount: params.payloadCount,
      attempt,
    }),
  );
  // ToolErrorSummary has no call id: its owner must match a failed result in the
  // proven terminal batch, or a stale/unrelated error could authorize finalization.
  const hasUnsettledToolError = Boolean(
    attempt.lastToolError &&
    (assistant?.stopReason !== "toolUse" ||
      !allToolsProvenSettled ||
      !failedToolNames.has(attempt.lastToolError.toolName)),
  );
  if (
    params.payloadCount !== 0 ||
    (!params.allowEmptyStopContinuation && hasOnlySilentAssistantReply(attempt.assistantTexts)) ||
    params.hasTerminalToolPresentation ||
    params.aborted ||
    ((params.timedOut || terminal.kind === "timeout") && !idlePromptTimeout) ||
    (terminal.kind === "failed" && !attempt.settledTurnFinalizationContext) ||
    (assistant?.stopReason === "toolUse" ? !allToolsProvenSettled : !emptyStopAfterSettledTools) ||
    intentionalTermination ||
    hasUnsettledToolError ||
    hasAsyncActivity(attempt.toolMetas) ||
    hasAcceptedSessionSpawn(attempt.acceptedSessionSpawns) ||
    attempt.clientToolCalls ||
    attempt.yieldDetected ||
    attempt.didSendDeterministicApprovalPrompt ||
    // A rejected tool call resumes through the malformed-call continuation; a final-answer
    // pass here would drop the action the model was still taking.
    isMalformedToolCallAssistantTurn(
      attempt.currentAttemptAssistant ?? attempt.lastAssistant ?? null,
    )
  ) {
    return null;
  }
  if (hasCompletedMessagingToolDeliveryEvidence(attempt)) {
    return null;
  }
  if (
    !shouldApplyNonVisibleTurnRetryGuard({
      provider: params.provider,
      modelId: params.modelId,
      modelApi: params.modelApi,
      executionContract: params.executionContract,
    })
  ) {
    return null;
  }
  return allToolsProvenSettled && failedToolNames.size > 0
    ? `${SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION} ${TOOL_FAILURE_INSTRUCTION}`
    : SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION;
}

/**
 * Builds the retry instruction for empty assistant turns when the provider/model
 * is eligible for non-visible turn recovery.
 */
export function resolveEmptyResponseRetryInstruction(params: {
  provider?: string;
  modelId?: string;
  modelApi?: string;
  executionContract?: string;
  payloadCount: number;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  // Same continuation policy as resolveReasoningOnlyRetryInstruction: the
  // visible-answer retry appends an internal control prompt instead of replaying
  // the prompt, so settled tool side effects do not block it.
  if (shouldSkipNonVisibleTurnRetry({ ...params, tolerateSideEffects: true })) {
    return null;
  }
  if (hasContinuationBlockingSideEffects(params.attempt)) {
    return null;
  }

  if (
    !isEmptyResponseAssistantTurn({
      payloadCount: params.payloadCount,
      attempt: params.attempt,
    })
  ) {
    return null;
  }

  const assistant = params.attempt.currentAttemptAssistant ?? params.attempt.lastAssistant ?? null;
  if (
    assistant?.stopReason === "stop" &&
    isOllamaIncompleteTurnProvider(params.provider) &&
    !hasPositiveOutputTokenUsage(assistant)
  ) {
    return null;
  }

  if (
    shouldApplyNonVisibleTurnRetryGuard({
      provider: params.provider,
      modelId: params.modelId,
      modelApi: params.modelApi,
      executionContract: params.executionContract,
    }) ||
    // Keep the generic zero-usage stop retry for providers that expose a
    // provider-neutral "nothing was generated" signal, even outside the
    // provider allowlist above.
    isZeroUsageEmptyStopAssistantTurn(assistant)
  ) {
    return EMPTY_RESPONSE_RETRY_INSTRUCTION;
  }

  return null;
}
