// Talk session controller coordinates voice session state and output activity.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { createTalkEventSequencer, } from "./talk-events.js";
function defaultTalkEventPayload(payload) {
    return payload === undefined ? {} : payload;
}
/**
 * Creates a per-session Talk controller that emits correlated turn and output-audio events.
 */
export function createTalkSessionController(params, options = {}) {
    const { maxRecentEvents = 20, turnIdPrefix = "turn", ...context } = params;
    const sequencer = options.sequencer ?? createTalkEventSequencer(context, { now: options.now });
    const recentEvents = [];
    let activeTurnId;
    let outputAudioActive = false;
    let turnSeq = 0;
    const remember = (event) => {
        // Keep only recent events for diagnostics; the authoritative transcript lives with
        // downstream observers/loggers, so this bounded buffer must not grow with session length.
        recentEvents.push(event);
        if (recentEvents.length > maxRecentEvents) {
            recentEvents.splice(0, recentEvents.length - maxRecentEvents);
        }
        try {
            options.onEvent?.(event);
        }
        catch {
            // Diagnostics hooks must not break Talk delivery.
        }
        return event;
    };
    const emit = (input) => {
        return remember(sequencer.next(input));
    };
    const resolveActiveTurn = (requestedTurnId) => {
        // Caller-supplied turn ids protect async output callbacks from closing a newer turn.
        if (!activeTurnId) {
            return { ok: false, reason: "no_active_turn" };
        }
        const normalizedRequested = normalizeOptionalString(requestedTurnId);
        if (normalizedRequested && normalizedRequested !== activeTurnId) {
            return { ok: false, reason: "stale_turn" };
        }
        return activeTurnId;
    };
    const ensureTurn = (ensureParams = {}) => {
        if (activeTurnId) {
            return { turnId: activeTurnId };
        }
        return startTurn(ensureParams);
    };
    const startTurn = (startParams = {}) => {
        const turnId = normalizeOptionalString(startParams.turnId) ?? `${turnIdPrefix}-${++turnSeq}`;
        outputAudioActive = false;
        activeTurnId = turnId;
        return {
            turnId,
            event: emit({
                type: "turn.started",
                turnId,
                payload: defaultTalkEventPayload(startParams.payload),
            }),
        };
    };
    const finishTurn = (type, paramsForTurn = {}) => {
        const turnId = resolveActiveTurn(paramsForTurn.turnId);
        if (typeof turnId !== "string") {
            return turnId;
        }
        outputAudioActive = false;
        activeTurnId = undefined;
        return {
            ok: true,
            turnId,
            event: emit({
                type,
                turnId,
                payload: defaultTalkEventPayload(paramsForTurn.payload),
                final: true,
            }),
        };
    };
    return {
        get activeTurnId() {
            return activeTurnId;
        },
        context,
        get outputAudioActive() {
            return outputAudioActive;
        },
        get recentEvents() {
            return recentEvents;
        },
        clearActiveTurn() {
            activeTurnId = undefined;
            outputAudioActive = false;
        },
        emit,
        ensureTurn,
        startTurn,
        endTurn(paramsForTurn) {
            return finishTurn("turn.ended", paramsForTurn);
        },
        cancelTurn(paramsForTurn) {
            return finishTurn("turn.cancelled", paramsForTurn);
        },
        finishOutputAudio(paramsForOutput = {}) {
            if (!outputAudioActive) {
                return undefined;
            }
            const turnId = resolveActiveTurn(paramsForOutput.turnId);
            if (typeof turnId !== "string") {
                return undefined;
            }
            outputAudioActive = false;
            return emit({
                type: "output.audio.done",
                turnId,
                payload: defaultTalkEventPayload(paramsForOutput.payload),
                final: true,
            });
        },
        startOutputAudio(paramsForOutput = {}) {
            const turn = ensureTurn({ turnId: paramsForOutput.turnId, payload: {} });
            if (outputAudioActive) {
                // Providers can emit duplicate start notifications; return the active turn without
                // emitting a second start event so observers see one output-audio span.
                return { turnId: turn.turnId };
            }
            outputAudioActive = true;
            return {
                turnId: turn.turnId,
                event: emit({
                    type: "output.audio.started",
                    turnId: turn.turnId,
                    payload: defaultTalkEventPayload(paramsForOutput.payload),
                }),
            };
        },
    };
}
/**
 * Normalizes legacy realtime transport names into Talk transport families.
 */
export function normalizeTalkTransport(value) {
    const normalized = normalizeOptionalString(value);
    if (!normalized) {
        return undefined;
    }
    if (normalized === "webrtc-sdp") {
        return "webrtc";
    }
    if (normalized === "json-pcm-websocket") {
        return "provider-websocket";
    }
    return normalized;
}
