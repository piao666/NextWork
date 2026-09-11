/** Process-local prompt projection state owned by an embedded session lifecycle. */
import { pruneMapToMaxSize } from "../../infra/map-size.js";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const MAX_SESSION_PROMPT_STATES = 64;
const MAX_ACTIVE_PROJECT_KEYS = 4;
const SESSION_PROMPT_STATES_KEY = Symbol.for("openclaw.embeddedSessionPromptStates");
const sessionPromptStates = resolveGlobalSingleton(SESSION_PROMPT_STATES_KEY, () => new Map());
export function createToolResultPromptProjectionState() {
    return {
        replacements: new Map(),
        frozen: new Set(),
        ambiguousBaseKeys: new Set(),
        sourceTextByKey: new Map(),
    };
}
function createSessionPromptState() {
    return {
        activeProjectKeys: [],
        toolResults: createToolResultPromptProjectionState(),
        sentUserTurnIds: new Set(),
    };
}
export function cloneToolResultPromptProjectionState(state) {
    return {
        replacements: new Map(state.replacements),
        frozen: new Set(state.frozen),
        ambiguousBaseKeys: new Set(state.ambiguousBaseKeys),
        sourceTextByKey: new Map(state.sourceTextByKey),
    };
}
export function getEmbeddedSessionPromptState(sessionId) {
    const existing = sessionPromptStates.get(sessionId);
    if (existing) {
        sessionPromptStates.delete(sessionId);
        sessionPromptStates.set(sessionId, existing);
        return existing;
    }
    const created = createSessionPromptState();
    sessionPromptStates.set(sessionId, created);
    pruneMapToMaxSize(sessionPromptStates, MAX_SESSION_PROMPT_STATES);
    return created;
}
/** Records the prepared repository identity and snapshots this session's LRU active set. */
export function prepareEmbeddedSessionActiveProjectKeys(sessionId, projectKey) {
    const state = getEmbeddedSessionPromptState(sessionId);
    if (projectKey) {
        const existing = state.activeProjectKeys.indexOf(projectKey);
        if (existing >= 0) {
            state.activeProjectKeys.splice(existing, 1);
        }
        state.activeProjectKeys.unshift(projectKey);
        state.activeProjectKeys.length = Math.min(state.activeProjectKeys.length, MAX_ACTIVE_PROJECT_KEYS);
    }
    // Consumers use set membership today; LRU order is retained for a possible future graduated boost.
    return [...state.activeProjectKeys];
}
export function clearEmbeddedSessionPromptStates(sessionIds) {
    for (const sessionId of sessionIds) {
        const normalized = sessionId?.trim();
        if (normalized) {
            sessionPromptStates.delete(normalized);
        }
    }
}
export function markSessionUserTurnsSent(state, messages) {
    for (const message of messages) {
        if (message.role !== "user") {
            continue;
        }
        const idempotencyKey = message.idempotencyKey;
        if (typeof idempotencyKey === "string" && idempotencyKey.length > 0) {
            state.sentUserTurnIds.add(idempotencyKey);
        }
    }
}
export function hasSessionUserTurnBeenSent(state, message) {
    if (!message || message.role !== "user") {
        return undefined;
    }
    const idempotencyKey = message.idempotencyKey;
    return typeof idempotencyKey === "string" && idempotencyKey.length > 0
        ? state.sentUserTurnIds.has(idempotencyKey)
        : undefined;
}
