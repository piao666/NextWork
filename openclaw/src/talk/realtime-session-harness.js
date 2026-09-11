import { createRealtimeVoiceAgentTalkbackQueue, } from "./agent-talkback-runtime.js";
import { createRealtimeVoiceForcedConsultCoordinator, } from "./forced-consult-coordinator.js";
import { recordTalkObservabilityEvent } from "./observability.js";
import { createRealtimeVoiceOutputActivityTracker, } from "./output-activity-tracker.js";
import { extendRealtimeVoiceOutputEchoSuppression, getRealtimeVoiceBridgeEventHealth, getRealtimeVoiceTranscriptHealth, isLikelyRealtimeVoiceAssistantEchoTranscript, recordRealtimeVoiceBridgeEvent, recordRealtimeVoiceTranscript, } from "./session-log-runtime.js";
import { createRealtimeVoiceBridgeSession, } from "./session-runtime.js";
import { createTalkSessionController, } from "./talk-session-controller.js";
const MAX_SETTLED_RESPONSE_IDS = 64;
const harnessResponseOwners = new WeakMap();
/** Core-only adapter for direct provider bridges that cannot use createBridge(). */
export function handleRealtimeVoiceHarnessBridgeEvent(harness, event) {
    const owner = harnessResponseOwners.get(harness);
    owner?.claimResponseEvent(event);
    return owner?.finishLegacyEvent(event);
}
export function createRealtimeVoiceSessionHarness(params) {
    let closed = false;
    let bridge;
    let lastInputAt;
    let lastOutputAt;
    let lastSuppressedInputAt;
    let lastInputBytes = 0;
    let suppressedInputBytes = 0;
    let suppressInputUntilMs = 0;
    let lastOutputPlayableUntilMs = 0;
    let outputFlushGeneration = 0;
    let responseOwnerTurnId;
    let responseOwnerId;
    let suppressNextUnkeyedLegacyTerminal = false;
    const settledResponseIds = new Set();
    const settledResponseIdOrder = [];
    const transcript = [];
    const bridgeEvents = [];
    const outputActivity = createRealtimeVoiceOutputActivityTracker();
    const transcriptLookbackMs = params.transcriptLookbackMs ?? params.echoSuppression?.transcriptLookbackMs;
    const forcedConsults = createRealtimeVoiceForcedConsultCoordinator(params.forcedConsults);
    const talk = createTalkSessionController({ maxRecentEvents: 40, ...params.talk }, {
        onEvent: (event) => {
            recordTalkObservabilityEvent(event);
            params.onTalkEvent?.(event);
        },
    });
    const talkback = params.talkback
        ? createRealtimeVoiceAgentTalkbackQueue({
            ...params.talkback,
            isStopped: () => closed,
        })
        : undefined;
    const ensureTurn = () => {
        const turnId = talk.ensureTurn({ payload: params.talkPayloads.turnStarted() }).turnId;
        responseOwnerTurnId ??= turnId;
        return turnId;
    };
    const rememberSettledResponse = (responseId) => {
        if (!responseId || settledResponseIds.has(responseId)) {
            return;
        }
        settledResponseIds.add(responseId);
        settledResponseIdOrder.push(responseId);
        if (settledResponseIdOrder.length > MAX_SETTLED_RESPONSE_IDS) {
            const oldest = settledResponseIdOrder.shift();
            if (oldest) {
                settledResponseIds.delete(oldest);
            }
        }
    };
    const claimResponseEvent = (event) => {
        if (event.direction !== "server" || event.type !== "response.created") {
            return;
        }
        responseOwnerTurnId = ensureTurn();
        responseOwnerId = event.responseId;
        suppressNextUnkeyedLegacyTerminal = false;
    };
    const finishResponse = (outcome, source) => {
        if (outcome.responseId && settledResponseIds.has(outcome.responseId)) {
            return { ok: false, reason: "no_active_turn" };
        }
        if (outcome.responseId && responseOwnerId && outcome.responseId !== responseOwnerId) {
            return { ok: false, reason: "stale_turn" };
        }
        const turnId = responseOwnerTurnId ?? talk.activeTurnId;
        if (!turnId) {
            return { ok: false, reason: "no_active_turn" };
        }
        if (talk.activeTurnId !== turnId) {
            return { ok: false, reason: "stale_turn" };
        }
        talk.finishOutputAudio({
            turnId,
            payload: params.talkPayloads.outputAudioDone(outcome.status),
        });
        if (outcome.status === "failed" || outcome.status === "incomplete") {
            talk.emit({
                type: "session.error",
                turnId,
                payload: outcome,
                final: true,
            });
        }
        const payload = params.talkPayloads.turnEnded(outcome.status);
        const result = outcome.status === "cancelled"
            ? talk.cancelTurn({ turnId, payload })
            : talk.endTurn({ turnId, payload });
        if (result.ok) {
            rememberSettledResponse(outcome.responseId);
            if (!outcome.responseId && source === "typed") {
                // Current typed providers emit the legacy bridge event in the same dispatch.
                // Suppress that unkeyed twin without treating arbitrary later events as typed.
                suppressNextUnkeyedLegacyTerminal = true;
            }
            if (!responseOwnerId || !outcome.responseId || responseOwnerId === outcome.responseId) {
                responseOwnerTurnId = undefined;
                responseOwnerId = undefined;
            }
        }
        return result;
    };
    const finishLegacyEvent = (event) => {
        if (event.direction !== "server" ||
            (event.type !== "response.done" && event.type !== "response.cancelled")) {
            return undefined;
        }
        if (event.responseId && settledResponseIds.has(event.responseId)) {
            return undefined;
        }
        if (!event.responseId && suppressNextUnkeyedLegacyTerminal) {
            suppressNextUnkeyedLegacyTerminal = false;
            return undefined;
        }
        const outcome = {
            status: event.type === "response.cancelled" ? "cancelled" : "completed",
            ...(event.responseId ? { responseId: event.responseId } : {}),
        };
        return finishResponse(outcome, "legacy").ok ? outcome : undefined;
    };
    const flushOutput = (flush) => {
        outputFlushGeneration += 1;
        suppressInputUntilMs = 0;
        lastOutputPlayableUntilMs = 0;
        flush();
    };
    const harness = {
        forcedConsults,
        outputActivity,
        talk,
        talkback,
        transcript,
        close() {
            if (closed) {
                return;
            }
            closed = true;
            talkback?.close();
            forcedConsults.clear();
            responseOwnerTurnId = undefined;
            responseOwnerId = undefined;
        },
        createBridge(bridgeParams) {
            bridge = createRealtimeVoiceBridgeSession({
                ...bridgeParams,
                onTranscript: (role, text, isFinal) => {
                    if (isFinal) {
                        harness.recordTranscript(role, text);
                    }
                    bridgeParams.onTranscript?.(role, text, isFinal);
                },
                onEvent: (event) => {
                    claimResponseEvent(event);
                    const legacyOutcome = finishLegacyEvent(event);
                    if (legacyOutcome) {
                        bridgeParams.onResponseDone?.(legacyOutcome);
                    }
                    if (params.captureBridgeEvents !== false) {
                        recordRealtimeVoiceBridgeEvent(bridgeEvents, event);
                    }
                    bridgeParams.onEvent?.(event);
                },
                onResponseDone: (outcome) => {
                    if (finishResponse(outcome, "typed").ok) {
                        bridgeParams.onResponseDone?.(outcome);
                    }
                },
            });
            return bridge;
        },
        emit: (input) => talk.emit(input),
        ensureTurn,
        endTurn(reason = "completed") {
            const result = talk.endTurn({ payload: params.talkPayloads.turnEnded(reason) });
            if (result.ok) {
                responseOwnerTurnId = undefined;
                responseOwnerId = undefined;
            }
        },
        finishResponse(outcome) {
            return finishResponse(outcome, "typed");
        },
        finishOutputAudio(reason) {
            talk.finishOutputAudio({ payload: params.talkPayloads.outputAudioDone(reason) });
        },
        flushOutput,
        getHealth(healthParams) {
            const output = outputActivity.snapshot();
            return {
                providerConnected: healthParams.providerConnected,
                realtimeReady: healthParams.realtimeReady,
                audioInputActive: lastInputBytes > 0,
                audioOutputActive: outputActivity.isActive(),
                lastInputAt,
                lastOutputAt,
                lastSuppressedInputAt,
                lastInputBytes,
                lastOutputBytes: output.sinkAudioBytes,
                suppressedInputBytes,
                ...getRealtimeVoiceTranscriptHealth(transcript),
                ...(bridge ? getRealtimeVoiceBridgeEventHealth(bridgeEvents) : {}),
                recentTalkEvents: talk.recentEvents.slice(-20).map((event) => ({
                    id: event.id,
                    type: event.type,
                    sessionId: event.sessionId,
                    turnId: event.turnId,
                    seq: event.seq,
                    timestamp: event.timestamp,
                    final: event.final,
                })),
            };
        },
        handleBargeIn(options, fallbackFlush) {
            suppressInputUntilMs = 0;
            const flushGeneration = outputFlushGeneration;
            bridge?.handleBargeIn(options);
            if (flushGeneration === outputFlushGeneration) {
                flushOutput(fallbackFlush);
            }
        },
        isLikelyAssistantEchoTranscript(text) {
            return transcriptLookbackMs === undefined
                ? false
                : isLikelyRealtimeVoiceAssistantEchoTranscript({
                    transcript,
                    text,
                    lookbackMs: transcriptLookbackMs,
                });
        },
        isOutputPlaybackWindowActive() {
            return Date.now() <= Math.max(lastOutputPlayableUntilMs, suppressInputUntilMs);
        },
        recordInputAudio(audio) {
            if (Date.now() < suppressInputUntilMs) {
                lastSuppressedInputAt = new Date().toISOString();
                suppressedInputBytes += audio.byteLength;
                return false;
            }
            lastInputAt = new Date().toISOString();
            lastInputBytes += audio.byteLength;
            harness.emit({
                type: "input.audio.delta",
                turnId: ensureTurn(),
                payload: params.talkPayloads.inputAudioDelta(audio),
            });
            return true;
        },
        recordOutputAudio(audio, activity = {}) {
            const turnId = ensureTurn();
            talk.startOutputAudio({
                turnId,
                payload: params.talkPayloads.outputAudioStarted(),
            });
            harness.emit({
                type: "output.audio.delta",
                turnId,
                payload: params.talkPayloads.outputAudioDelta(audio),
            });
            let audioMs = activity.audioMs;
            if (params.echoSuppression) {
                const suppression = extendRealtimeVoiceOutputEchoSuppression({
                    audio,
                    bytesPerMs: params.echoSuppression.bytesPerMs,
                    tailMs: params.echoSuppression.tailMs,
                    nowMs: Date.now(),
                    lastOutputPlayableUntilMs,
                    suppressInputUntilMs,
                });
                lastOutputPlayableUntilMs = suppression.lastOutputPlayableUntilMs;
                suppressInputUntilMs = suppression.suppressInputUntilMs;
                audioMs ??= suppression.durationMs;
            }
            outputActivity.markAudio({
                audioMs,
                sourceAudioBytes: activity.sourceAudioBytes ?? audio.byteLength,
                sinkAudioBytes: activity.sinkAudioBytes ?? audio.byteLength,
            });
            lastOutputAt = new Date().toISOString();
        },
        recordTranscript: (role, text) => recordRealtimeVoiceTranscript(transcript, role, text),
    };
    harnessResponseOwners.set(harness, { claimResponseEvent, finishLegacyEvent });
    return harness;
}
