import { AcpRuntimeError } from "../runtime/errors.js";
import { normalizeAcpErrorCode } from "./manager.utils.js";
import { normalizeText } from "./runtime-options.js";
function isCancellationStopReason(stopReason) {
    return stopReason === "cancel" || stopReason === "cancelled" || stopReason === "manual-cancel";
}
/** Resolves legacy and current done events to the manager's canonical terminal status. */
function resolveAcpTurnTerminalStatus(event) {
    return event.status ?? (isCancellationStopReason(event.stopReason) ? "cancelled" : "completed");
}
async function consumeAcpTurnEvents(params) {
    let streamError = null;
    let sawOutput = false;
    let terminalStatus;
    for await (const event of params.events) {
        if (!params.eventGate.open) {
            continue;
        }
        let forwardedEvent = event;
        if (event.type === "done") {
            // Legacy runTurn adapters may omit status but retain the cancellation reason.
            terminalStatus = resolveAcpTurnTerminalStatus(event);
            forwardedEvent = { ...event, status: terminalStatus };
        }
        else if (event.type === "error") {
            streamError = new AcpRuntimeError(normalizeAcpErrorCode(event.code), normalizeText(event.message) || "ACP turn failed before completion.", event.detailCode ? { detailCode: event.detailCode } : undefined);
        }
        else if (event.type === "text_delta" || event.type === "tool_call") {
            sawOutput = true;
            await params.onOutputEvent?.(event);
        }
        await params.onEvent?.(forwardedEvent);
    }
    if (params.eventGate.open && streamError) {
        throw streamError;
    }
    return {
        sawOutput,
        terminalStatus,
    };
}
function errorFromTurnResult(result) {
    return new AcpRuntimeError(normalizeAcpErrorCode(result.error.code), normalizeText(result.error.message) || "ACP turn failed before completion.", result.error.detailCode ? { detailCode: result.error.detailCode } : undefined);
}
function waitForQueuedEvents() {
    return new Promise((resolve) => {
        setTimeout(() => resolve("pending"), 0);
    });
}
async function notifyTerminalResult(params) {
    if (!params.eventGate.open) {
        return;
    }
    if (params.result.status === "completed" || params.result.status === "cancelled") {
        await params.onEvent?.({
            type: "done",
            status: params.result.status,
            ...(params.result.stopReason ? { stopReason: params.result.stopReason } : {}),
        });
        return;
    }
    await params.onEvent?.({
        type: "error",
        code: normalizeAcpErrorCode(params.result.error.code),
        ...(params.result.error.detailCode ? { detailCode: params.result.error.detailCode } : {}),
        message: normalizeText(params.result.error.message) || "ACP turn failed before completion.",
        ...(params.result.error.retryable === undefined
            ? {}
            : { retryable: params.result.error.retryable }),
    });
}
/** Consumes runtime turn APIs and emits normalized events while tracking output/terminal state. */
export async function consumeAcpTurnStream(params) {
    // Gateway admission can still close while runtime preparation is awaited.
    if (params.onBeforePrompt) {
        await params.onBeforePrompt();
    }
    if (params.runtime.startTurn) {
        // Submission readiness and terminal cleanup are independent backend-owned turn boundaries.
        const turn = params.runtime.startTurn(params.turn);
        let promptReadinessOpen = true;
        const readinessPromise = turn.promptStarted?.then(async () => {
            if (!promptReadinessOpen) {
                return { kind: "prompt-start-closed" };
            }
            await params.onPromptStarted?.({ authoritative: true });
            return { kind: "prompt-started" };
        }, (error) => ({ kind: "prompt-start-error", error }));
        const eventsPromise = consumeAcpTurnEvents({
            events: turn.events,
            eventGate: params.eventGate,
            onEvent: params.onEvent,
            onOutputEvent: params.onOutputEvent,
        }).then((outcome) => ({ kind: "events", outcome }), (error) => ({ kind: "event-error", error }));
        const resultPromise = turn.result.then((result) => {
            promptReadinessOpen = false;
            return { kind: "result", result };
        }, (error) => {
            promptReadinessOpen = false;
            return { kind: "result-error", error };
        });
        if (readinessPromise) {
            const readiness = await Promise.race([readinessPromise, resultPromise]);
            if (readiness.kind === "prompt-start-error") {
                await turn.closeStream({ reason: "turn-prompt-start-error" }).catch(() => { });
                // The canonical result settles only after backend persistence and client cleanup finish.
                const terminalOutcome = await resultPromise;
                if (terminalOutcome.kind === "result" && terminalOutcome.result.status === "completed") {
                    throw readiness.error;
                }
            }
        }
        else {
            // Third-party adapters predating readiness retain their existing output-based replay rules.
            await params.onPromptStarted?.({ authoritative: false });
        }
        let eventOutcome = null;
        let result = null;
        const firstOutcome = await Promise.race([eventsPromise, resultPromise]);
        if (firstOutcome.kind === "event-error") {
            await turn.closeStream({ reason: "turn-events-error" }).catch(() => { });
            throw firstOutcome.error;
        }
        if (firstOutcome.kind === "events") {
            eventOutcome = firstOutcome.outcome;
        }
        else if (firstOutcome.kind === "result-error") {
            await turn.closeStream({ reason: "turn-result-error" }).catch(() => { });
            throw firstOutcome.error;
        }
        else {
            result = firstOutcome.result;
        }
        if (!result) {
            const terminalOutcome = await resultPromise;
            if (terminalOutcome.kind === "result-error") {
                await turn.closeStream({ reason: "turn-result-error" }).catch(() => { });
                throw terminalOutcome.error;
            }
            result = terminalOutcome.result;
        }
        let closedTerminalStream = false;
        if (!eventOutcome) {
            let eventsOutcome = await Promise.race([eventsPromise, waitForQueuedEvents()]);
            if (eventsOutcome === "pending") {
                await turn.closeStream({ reason: `turn-result-${result.status}` }).catch(() => { });
                closedTerminalStream = true;
                eventsOutcome = await eventsPromise;
            }
            if (eventsOutcome.kind === "event-error") {
                throw eventsOutcome.error;
            }
            eventOutcome = eventsOutcome.outcome;
        }
        if (result.status !== "completed" && !closedTerminalStream) {
            await turn.closeStream({ reason: `turn-result-${result.status}` }).catch(() => { });
        }
        await notifyTerminalResult({
            result,
            eventGate: params.eventGate,
            onEvent: params.onEvent,
        });
        if (result.status === "failed") {
            throw errorFromTurnResult(result);
        }
        return {
            sawOutput: eventOutcome.sawOutput,
            terminalStatus: result.status,
        };
    }
    const events = params.runtime.runTurn(params.turn);
    await params.onPromptStarted?.({ authoritative: false });
    return await consumeAcpTurnEvents({
        events,
        eventGate: params.eventGate,
        onEvent: params.onEvent,
        onOutputEvent: params.onOutputEvent,
    });
}
