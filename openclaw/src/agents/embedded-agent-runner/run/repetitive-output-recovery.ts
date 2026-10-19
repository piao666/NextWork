/**
 * Recovers a turn whose visible answer is a degenerate run of one repeated
 * character (for example 251 "!").
 *
 * The non-visible answer guards in this directory all require *empty* visible
 * text, so a turn that contained nothing but a repeated symbol passed every one
 * of them and was reported as a successful answer. Detecting the shape of the
 * text closes that gap; the retry then either produces a real answer or falls
 * through to the incomplete-turn notice, which replaces the repetition.
 */
import { log } from "../logger.js";
import {
  joinAssistantTexts,
  type IncompleteTurnAttempt,
} from "./incomplete-turn-classification.js";
import {
  isEmbeddedRunTerminalAbort,
  isEmbeddedRunTerminalTimeout,
  type EmbeddedRunTerminalState,
} from "./terminal-outcome.js";
import type { EmbeddedRunTerminalRetryState } from "./terminal-retry-state.js";

export const REPETITIVE_OUTPUT_RETRY_LIMIT = 1;
// Thresholds stay deliberately tight. A repeated character is still a legal
// answer in principle (rules, separators, ASCII art), so the guard only fires
// on output that is long *and* almost entirely one or two characters.
const REPETITIVE_OUTPUT_MIN_CHARS = 100;
const REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS = 2;
const REPETITIVE_OUTPUT_MIN_DOMINANT_RATIO = 0.95;
// A run of one repeated character costs the provider one token per character,
// so an honest usage record reports about one output token per character. A
// separator line is tokenizer-merged (many symbols per token) and therefore
// fails this lower bound — this is the signal that keeps such runs out.
const REPETITIVE_OUTPUT_MIN_TOKENS_PER_CHAR = 0.85;
const REPETITIVE_OUTPUT_RETRY_INSTRUCTION =
  "The previous assistant turn produced only a long run of one repeated character instead of an answer, so that output carries no information for the user. Ignore it and produce the real user-visible answer to the request now. Do not repeat the character run.";

type RepetitiveOutputAttempt = Pick<
  IncompleteTurnAttempt,
  "assistantTexts" | "currentAttemptAssistant" | "lastAssistant"
>;

type TerminalAssistant = IncompleteTurnAttempt["lastAssistant"] | null | undefined;

function readPositiveOutputTokens(assistant: TerminalAssistant): number | undefined {
  if (!assistant || typeof assistant !== "object") {
    return undefined;
  }
  const usage = (assistant as { usage?: unknown }).usage;
  if (!usage || typeof usage !== "object") {
    return undefined;
  }
  const output = (usage as { output?: unknown }).output;
  return typeof output === "number" && Number.isFinite(output) && output > 0 ? output : undefined;
}

/** True when text is a long run of (almost) one repeated character. */
export function isRepetitiveText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < REPETITIVE_OUTPUT_MIN_CHARS) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const character of trimmed) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
    if (counts.size > REPETITIVE_OUTPUT_MAX_DISTINCT_CHARS) {
      return false;
    }
  }
  let dominant = 0;
  for (const count of counts.values()) {
    if (count > dominant) {
      dominant = count;
    }
  }
  return dominant / trimmed.length >= REPETITIVE_OUTPUT_MIN_DOMINANT_RATIO;
}

/**
 * True when the turn's visible answer degrades to repetition rather than
 * answering. Without a usage record the text shape alone decides; with one, an
 * implausible character-to-token ratio clears the turn.
 */
export function isRepetitiveAssistantTurn(attempt: RepetitiveOutputAttempt): boolean {
  const visibleText = joinAssistantTexts(attempt.assistantTexts);
  if (!isRepetitiveText(visibleText)) {
    return false;
  }
  const outputTokens = readPositiveOutputTokens(
    attempt.currentAttemptAssistant ?? attempt.lastAssistant,
  );
  if (outputTokens === undefined) {
    return true;
  }
  return outputTokens / visibleText.trim().length >= REPETITIVE_OUTPUT_MIN_TOKENS_PER_CHAR;
}

/** Builds the continuation instruction when the attempt's visible answer degenerated. */
export function resolveRepetitiveOutputRetryInstruction(params: {
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  if (
    params.aborted ||
    params.timedOut ||
    params.attempt.terminal.kind === "failed" ||
    params.attempt.clientToolCalls ||
    params.attempt.yieldDetected ||
    params.attempt.didSendDeterministicApprovalPrompt ||
    params.attempt.lastToolError ||
    // Same replay-safety precondition as the other visible-answer retries.
    params.attempt.replayMetadata.hadPotentialSideEffects ||
    !isRepetitiveAssistantTurn(params.attempt)
  ) {
    return null;
  }
  return REPETITIVE_OUTPUT_RETRY_INSTRUCTION;
}

/**
 * Arms one bounded continuation for a degenerate answer and reports whether the
 * run should retry. An exhausted continuation falls through to the ordinary
 * incomplete-turn resolution, which replaces the repetition with its notice.
 */
export function continueAfterRepetitiveOutput(input: {
  runParams: { runId: string; sessionId: string };
  attempt: IncompleteTurnAttempt;
  retryState: EmbeddedRunTerminalRetryState;
  terminalState: EmbeddedRunTerminalState;
  activeErrorContext: { provider: string; model: string };
  activateInternalPrompt: (prompt: string) => void;
}): boolean {
  const { outcome } = input.terminalState;
  const instruction = resolveRepetitiveOutputRetryInstruction({
    aborted: isEmbeddedRunTerminalAbort(outcome),
    timedOut: isEmbeddedRunTerminalTimeout(outcome),
    attempt: input.attempt,
  });
  if (!instruction) {
    return false;
  }
  const { retryState } = input;
  const context =
    `runId=${input.runParams.runId} sessionId=${input.runParams.sessionId} ` +
    `provider=${input.activeErrorContext.provider}/${input.activeErrorContext.model} ` +
    `visibleChars=${joinAssistantTexts(input.attempt.assistantTexts).trim().length}`;
  if (retryState.repetitiveOutputAttempts >= REPETITIVE_OUTPUT_RETRY_LIMIT) {
    log.warn(
      `repetitive assistant output continuations exhausted: ${context} ` +
        `attempts=${retryState.repetitiveOutputAttempts}/${REPETITIVE_OUTPUT_RETRY_LIMIT} — surfacing incomplete-turn error`,
    );
    return false;
  }
  retryState.repetitiveOutputAttempts += 1;
  input.activateInternalPrompt(instruction);
  log.warn(
    `repetitive assistant output detected: ${context} — retrying ` +
      `${retryState.repetitiveOutputAttempts}/${REPETITIVE_OUTPUT_RETRY_LIMIT} with visible-answer continuation`,
  );
  return true;
}