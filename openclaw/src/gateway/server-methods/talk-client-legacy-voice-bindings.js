// Connection-pinned voice-session bindings for shipped Talk clients that consult
// without creating a voice session. The map is module-private so every read and
// write prunes expired rows together; exposing it would let a caller resurrect a
// binding past its TTL or leak entries for closed connections.
const LEGACY_VOICE_BINDING_TTL_MS = 6 * 60 * 60000;
const legacyVoiceSessionByClient = new Map();
function legacyVoiceBindingKey(connId, sessionKey) {
    return `${connId}\0${sessionKey}`;
}
function pruneLegacyVoiceBindings(now) {
    for (const [key, binding] of legacyVoiceSessionByClient) {
        if (binding.expiresAt <= now) {
            legacyVoiceSessionByClient.delete(key);
        }
    }
}
/** Pins a resolved voice session to one connection so later consults reuse it. */
export function rememberLegacyVoiceBinding(params) {
    const now = Date.now();
    pruneLegacyVoiceBindings(now);
    legacyVoiceSessionByClient.set(legacyVoiceBindingKey(params.connId, params.sessionKey), {
        voiceSessionId: params.voiceSessionId,
        expiresAt: now + LEGACY_VOICE_BINDING_TTL_MS,
    });
}
/** Returns the pinned voice session id, dropping it first when the TTL has passed. */
export function readLegacyVoiceBinding(connId, sessionKey) {
    pruneLegacyVoiceBindings(Date.now());
    return legacyVoiceSessionByClient.get(legacyVoiceBindingKey(connId, sessionKey))?.voiceSessionId;
}
/** Releases the binding only when it still points at the closing voice session. */
export function forgetLegacyVoiceBinding(connId, sessionKey, voiceSessionId) {
    const key = legacyVoiceBindingKey(connId, sessionKey);
    if (legacyVoiceSessionByClient.get(key)?.voiceSessionId === voiceSessionId) {
        legacyVoiceSessionByClient.delete(key);
    }
}
