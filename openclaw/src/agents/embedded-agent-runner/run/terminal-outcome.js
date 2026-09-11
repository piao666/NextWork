import { buildAgentRunTerminalOutcomeFromAttempt, classifyAgentRunTerminalOutcome, } from "../../agent-run-terminal-outcome.js";
/** Projects private attempt metadata into the canonical agent terminal outcome. */
export function resolveEmbeddedRunAttemptTerminalOutcome(params) {
    return buildAgentRunTerminalOutcomeFromAttempt({
        terminal: params.attempt.terminal,
        promptTimeoutOutcome: params.attempt.promptTimeoutOutcome,
        assistant: params.assistant,
        abortSignal: params.abortSignal,
    });
}
export function isEmbeddedRunTerminalTimeout(outcome) {
    return classifyAgentRunTerminalOutcome(outcome) === "timeout";
}
export function isEmbeddedRunTerminalAbort(outcome) {
    return classifyAgentRunTerminalOutcome(outcome) === "cancellation";
}
export function isEmbeddedRunTerminalInterrupted(outcome) {
    return isEmbeddedRunTerminalTimeout(outcome) || isEmbeddedRunTerminalAbort(outcome);
}
/** Captures signal ownership with the outcome before async recovery can change the signal. */
export function resolveEmbeddedRunAttemptTerminalState(params) {
    const outcome = resolveEmbeddedRunAttemptTerminalOutcome(params);
    return {
        outcome,
        signalOwnedInterruption: isEmbeddedRunTerminalInterrupted(outcome) && params.abortSignal?.aborted === true,
    };
}
