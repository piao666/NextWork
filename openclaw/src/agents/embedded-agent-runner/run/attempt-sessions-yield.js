import { isTranscriptOnlyOpenClawAssistantMessage } from "../../../shared/transcript-only-openclaw-assistant.js";
/**
 * Handles sessions-yield interruption, persistence, and artifact cleanup.
 */
import { isRunnerAbortError } from "../abort.js";
import { waitForEmbeddedAbortSettle } from "./attempt-subscription-cleanup.js";
const SESSIONS_YIELD_INTERRUPT_CUSTOM_TYPE = "openclaw.sessions_yield_interrupt";
const SESSIONS_YIELD_CONTEXT_CUSTOM_TYPE = "openclaw.sessions_yield";
// Persist a hidden context reminder so the next turn knows why the runner stopped.
function buildSessionsYieldContextMessage(message) {
    return `${message}\n\n[Context: The previous turn ended intentionally via sessions_yield while waiting for a follow-up event.]`;
}
export async function waitForSessionsYieldAbortSettle(params) {
    await waitForEmbeddedAbortSettle({
        promise: params.settlePromise,
        runId: params.runId,
        sessionId: params.sessionId,
        reason: "sessions_yield",
    });
}
// Return a synthetic aborted response so agent runtime unwinds without a real provider call.
export function createYieldAbortedResponse(model) {
    const message = {
        role: "assistant",
        content: [{ type: "text", text: "" }],
        stopReason: "aborted",
        api: model.api ?? "",
        provider: model.provider ?? "",
        model: model.id ?? "",
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
            },
        },
        timestamp: Date.now(),
    };
    return {
        async *[Symbol.asyncIterator]() { },
        result: async () => message,
    };
}
// sessions_yield ends the turn as a clean handoff, not an interruption.
// turnHandoff:true tells agent-core to skip <turn_aborted> guidance
// (packages/agent-core/src/turn-interruption.ts); code keys the runner's
// own yield checks in attempt.ts and attempt-stream.ts.
export const SESSIONS_YIELD_ABORT_REASON = { code: "sessions_yield", turnHandoff: true };
/** True when a runner abort error was raised by the sessions_yield handoff. */
export function isSessionsYieldAbortError(err) {
    return isRunnerAbortError(err) && err instanceof Error && isSessionsYieldAbortReason(err.cause);
}
export function isSessionsYieldAbortReason(reason) {
    return (typeof reason === "object" &&
        reason !== null &&
        reason.code === "sessions_yield");
}
// Queue a hidden steering message so agent runtime injects it before the next
// LLM call once the current assistant turn finishes executing its tool calls.
export function queueSessionsYieldInterruptMessage(activeSession) {
    activeSession.agent.steer({
        role: "custom",
        customType: SESSIONS_YIELD_INTERRUPT_CUSTOM_TYPE,
        content: "[sessions_yield interrupt]",
        display: false,
        details: { source: "sessions_yield" },
        timestamp: Date.now(),
    });
}
// Append the caller-provided yield payload as a hidden session message once the run is idle.
export async function persistSessionsYieldContextMessage(activeSession, message) {
    await activeSession.sendCustomMessage({
        customType: SESSIONS_YIELD_CONTEXT_CUSTOM_TYPE,
        content: buildSessionsYieldContextMessage(message),
        display: false,
        details: { source: "sessions_yield", message },
    }, { triggerTurn: false });
}
// Remove the synthetic yield interrupt + aborted assistant entry from the live transcript.
// After strip, the transcript must end with a non-assistant role so subagent
// completion auto-announce can inject a continuation turn.
export function stripSessionsYieldArtifacts(activeSession) {
    const strippedMessages = activeSession.messages.slice();
    // The tool-calling assistant turn and synthetic abort artifacts form one
    // non-continuable suffix after sessions_yield.
    while (strippedMessages.length > 0) {
        const last = strippedMessages.at(-1);
        const removable = last?.role === "assistant" ||
            (last?.role === "custom" && last.customType === SESSIONS_YIELD_INTERRUPT_CUSTOM_TYPE);
        if (!removable) {
            break;
        }
        strippedMessages.pop();
    }
    const removedMessages = activeSession.messages.slice(strippedMessages.length);
    if (removedMessages.length === 0) {
        return;
    }
    activeSession.agent.state.messages = strippedMessages;
    // The interrupt marker can settle independently in live and persisted state.
    // Only assistant removals need the live-suffix cap to prevent data loss.
    let remainingAssistantCount = removedMessages.filter((message) => message.role === "assistant").length;
    activeSession.sessionManager.removeTrailingEntries((entry) => {
        if (entry.type === "custom_message" &&
            entry.customType === SESSIONS_YIELD_INTERRUPT_CUSTOM_TYPE) {
            return true;
        }
        if (entry.type !== "message" ||
            entry.message.role !== "assistant" ||
            remainingAssistantCount === 0) {
            return false;
        }
        remainingAssistantCount -= 1;
        return true;
    }, {
        preserveTrailing: (entry) => entry.type === "custom" ||
            entry.type === "label" ||
            entry.type === "session_info" ||
            (entry.type === "message" && isTranscriptOnlyOpenClawAssistantMessage(entry.message)),
    });
}
