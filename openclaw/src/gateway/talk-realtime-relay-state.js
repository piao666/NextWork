import { randomUUID } from "node:crypto";
export const RELAY_SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_AUDIO_BASE64_BYTES = 512 * 1024;
export const MAX_RELAY_SESSIONS_PER_CONN = 2;
export const MAX_RELAY_SESSIONS_GLOBAL = 64;
const RELAY_EVENT = "talk.event";
export const RELAY_TRANSCRIPT_ECHO_LOOKBACK_MS = 12000;
export const noFallbackRelayOutputFlush = () => { };
export class TalkRealtimeRelayOutputOwnership {
    activeTurnId;
    ensureTurn;
    fail;
    mode = "turn-bound";
    phase = "unowned";
    outputGeneration = 0;
    turnId;
    responseId;
    drain;
    constructor(activeTurnId, ensureTurn, fail) {
        this.activeTurnId = activeTurnId;
        this.ensureTurn = ensureTurn;
        this.fail = fail;
    }
    responseCreated(responseId) {
        const normalizedResponseId = responseId?.trim();
        if (this.phase === "unowned") {
            Object.assign(this, {
                mode: normalizedResponseId ? "exact-response" : "turn-bound",
                phase: "owned",
                turnId: this.ensureTurn(),
                responseId: normalizedResponseId,
            });
            return true;
        }
        if (this.phase === "owned" &&
            this.mode === "exact-response" &&
            normalizedResponseId &&
            normalizedResponseId === this.responseId) {
            return true;
        }
        this.fail("Realtime provider output has no live response owner.");
        return false;
    }
    resolve(claim) {
        const activeTurnId = this.activeTurnId();
        if (this.phase !== "cancelling" &&
            activeTurnId &&
            this.mode === "turn-bound" &&
            claim &&
            this.phase === "unowned") {
            Object.assign(this, { phase: "owned", turnId: activeTurnId });
        }
        const turnId = this.phase === "owned" && this.turnId === activeTurnId ? activeTurnId : undefined;
        if (!turnId && (claim || this.phase === "owned")) {
            this.fail("Realtime provider output has no live response owner.");
        }
        return turnId;
    }
    finish(responseId, cancellationEvent = false) {
        const cancelled = this.phase === "cancelling";
        if ((cancellationEvent && !cancelled) ||
            (this.mode === "exact-response" &&
                (this.phase === "unowned" || this.responseId !== responseId))) {
            return "ignore";
        }
        this.drain?.resolve();
        Object.assign(this, { phase: "unowned", turnId: undefined, responseId: undefined });
        return cancelled ? "cancelled" : "completed";
    }
    bind(provider, runAgentConsult) {
        return {
            ...provider,
            createBridge: (request) => provider.createBridge({
                ...request,
                onEvent: (event) => {
                    if (event.direction === "server" &&
                        event.type === "response.created" &&
                        !this.responseCreated(event.responseId)) {
                        return;
                    }
                    request.onEvent?.(event);
                },
                runAgentConsult,
            }),
        };
    }
}
export const relaySessions = new Map();
// Closed relays leave the active map immediately so late provider/client events
// are ignored, but their accepted transcript prefix still owns bounded memory
// until durable close settles. Session limits count both maps.
export const drainingRelaySessions = new Set();
export function adoptRelayProviderToolCallId(session, providerCallId) {
    const current = session.relayToolCallIdsByProviderId.get(providerCallId);
    if (current) {
        if (session.toolCalls.isAgentCompleted(current) ||
            session.toolCalls.isProviderCompleted(providerCallId)) {
            return undefined;
        }
        return current;
    }
    const relayCallId = session.toolCalls.isAgentCompleted(providerCallId)
        ? `relay-${randomUUID()}`
        : providerCallId;
    // Realtime protocols define no replay window. Retain every admitted identity
    // for the session and fail closed at the hard cap instead of evicting dedupe state.
    if (!session.toolCalls.tryAdmit([providerCallId, relayCallId])) {
        return undefined;
    }
    session.toolCalls.deleteProviderCompleted(providerCallId);
    session.toolCalls.deleteAgentCompleted(relayCallId);
    session.providerToolCallIds.set(relayCallId, providerCallId);
    session.relayToolCallIdsByProviderId.set(providerCallId, relayCallId);
    return relayCallId;
}
export function resolveRelayProviderToolCallId(session, relayCallId) {
    return session.providerToolCallIds.get(relayCallId) ?? relayCallId;
}
export function broadcastToOwner(context, connId, event) {
    // Classify the materialized Talk event so final results cannot be mistaken
    // for transient tool progress by individual provider callback paths.
    const delivery = relayEventDeliveryOptions(event, event.talkEvent);
    context.broadcastToConnIds(RELAY_EVENT, event, new Set([connId]), delivery);
}
function relayEventDeliveryOptions(event, talkEvent) {
    switch (event.type) {
        case "audio":
        case "inputAudio":
            return { dropIfSlow: true };
        case "transcript":
            return { dropIfSlow: !event.final };
        case "toolProgress":
        case "toolResult":
            return { dropIfSlow: talkEvent?.final !== true };
        default:
            return { dropIfSlow: false };
    }
}
export function ensureRelayTurn(session) {
    const turn = session.harness.talk.ensureTurn();
    if (turn.event) {
        broadcastToOwner(session.context, session.connId, {
            relaySessionId: session.id,
            type: "inputAudio",
            byteLength: 0,
            talkEvent: turn.event,
        });
    }
    return turn.turnId;
}
