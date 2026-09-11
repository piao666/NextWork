// Gateway Talk handoff registry.
// Manages short-lived browser Talk rooms, tokens, events, and turn ownership.
import { randomBytes, randomUUID } from "node:crypto";
import { asDateTimestampMs, isFutureDateTimestampMs, resolveDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { sha256Base64Url } from "../infra/crypto-digest.js";
import { resolveGlobalMap } from "../shared/global-singleton.js";
import { recordTalkObservabilityEvent } from "../talk/observability.js";
import { createTalkSessionController, } from "../talk/talk-session-controller.js";
const DEFAULT_TALK_HANDOFF_TTL_MS = 10 * 60 * 1000;
const MAX_TALK_HANDOFF_TTL_MS = 60 * 60 * 1000;
const handoffs = resolveGlobalMap(Symbol.for("openclaw.talkHandoffs"), "close-and-restart");
/** Creates a short-lived Talk room and returns the only plaintext join token. */
export function createTalkHandoff(params) {
    pruneExpiredTalkHandoffs();
    const rawCreatedAt = Date.now();
    const createdAt = resolveDateTimestampMs(rawCreatedAt);
    const ttlMs = normalizeTtlMs(params.ttlMs);
    const expiresAt = resolveExpiresAtMsFromDurationMs(ttlMs, { nowMs: rawCreatedAt }) ?? 0;
    const id = randomUUID();
    const roomId = `talk_${id}`;
    const token = randomBytes(32).toString("base64url");
    const room = createTalkHandoffRoom({
        roomId,
        mode: params.mode ?? "stt-tts",
        transport: params.transport ?? "managed-room",
        brain: params.brain ?? "agent-consult",
        provider: params.provider,
    });
    const record = {
        id,
        roomId,
        roomUrl: `/talk/rooms/${roomId}`,
        tokenHash: hashTalkHandoffToken(token),
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        channel: params.channel,
        target: params.target,
        provider: params.provider,
        model: params.model,
        voice: params.voice,
        mode: params.mode ?? "stt-tts",
        transport: params.transport ?? "managed-room",
        brain: params.brain ?? "agent-consult",
        createdAt,
        expiresAt,
        room,
    };
    appendTalkHandoffRoomEvent(record, {
        type: "session.started",
        payload: { handoffId: id, roomId },
    });
    handoffs.set(id, record);
    return { ...toPublicTalkHandoffRecord(record), token };
}
/** Returns a non-expired handoff record for gateway-internal callers. */
export function getTalkHandoff(id) {
    pruneExpiredTalkHandoffs();
    return handoffs.get(id);
}
/** Revokes a handoff and emits the final room-close event if it existed. */
export function revokeTalkHandoff(id) {
    pruneExpiredTalkHandoffs();
    const record = handoffs.get(id);
    if (!record) {
        return { revoked: false, events: [] };
    }
    const event = appendTalkHandoffRoomEvent(record, {
        type: "session.closed",
        payload: { reason: "revoked", handoffId: id, roomId: record.roomId },
        final: true,
    });
    handoffs.delete(id);
    return {
        revoked: true,
        roomId: record.roomId,
        activeClientId: record.room.activeClientId,
        events: [event],
    };
}
function normalizeTtlMs(value) {
    if (!Number.isFinite(value) || value === undefined) {
        return DEFAULT_TALK_HANDOFF_TTL_MS;
    }
    return Math.min(Math.max(Math.trunc(value), 1000), MAX_TALK_HANDOFF_TTL_MS);
}
function pruneExpiredTalkHandoffs(now = Date.now()) {
    const validNow = asDateTimestampMs(now);
    if (validNow === undefined) {
        return;
    }
    for (const [id, record] of handoffs) {
        if (!isFutureDateTimestampMs(record.expiresAt, { nowMs: validNow })) {
            appendTalkHandoffRoomEvent(record, {
                type: "session.closed",
                payload: { reason: "expired", handoffId: id, roomId: record.roomId },
                final: true,
            });
            handoffs.delete(id);
        }
    }
}
function hashTalkHandoffToken(token) {
    return sha256Base64Url(token);
}
function toPublicTalkHandoffRecord(record) {
    const { tokenHash: _tokenHash, room: _room, ...publicRecord } = record;
    return {
        ...publicRecord,
        room: {
            activeClientId: record.room.activeClientId,
            activeTurnId: record.room.talk.activeTurnId,
            recentTalkEvents: [...record.room.talk.recentEvents],
        },
    };
}
function createTalkHandoffRoom(params) {
    return {
        talk: createTalkSessionController({
            sessionId: params.roomId,
            mode: params.mode,
            transport: params.transport,
            brain: params.brain,
            provider: params.provider,
        }, { onEvent: recordTalkObservabilityEvent }),
    };
}
function appendTalkHandoffRoomEvent(record, input) {
    return record.room.talk.emit(input);
}
