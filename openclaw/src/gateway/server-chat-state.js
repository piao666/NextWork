import { normalizeLiveAssistantBufferedText, projectLiveAssistantBufferedText, } from "./live-chat-projector.js";
import { updateChatRunProgressSnapshot } from "./server-chat-progress-snapshot.js";
let chatRunOrderingSequence = 0;
function nextChatRunOrderingSequence() {
    chatRunOrderingSequence += 1;
    return chatRunOrderingSequence;
}
/** Stamp a chat run registration with the process-local ordering metadata used for abort freshness checks. */
function createChatRunEntry(entry) {
    return {
        ...entry,
        registeredSequence: nextChatRunOrderingSequence(),
    };
}
/** Create an abort marker ordered against chat run registrations, using a shared monotonic sequence. */
export function createChatAbortMarker(now = Date.now()) {
    return { abortedAtMs: now, sequence: nextChatRunOrderingSequence() };
}
/** Return the wall-clock timestamp used by maintenance TTL pruning. */
export function chatAbortMarkerTimestampMs(marker) {
    return marker.abortedAtMs;
}
/**
 * Return whether an abort marker should suppress events for the given chat run registration.
 * The shared monotonic sequence keeps same-millisecond aborts ordered; a missing
 * entry preserves suppress-on-presence behavior.
 */
export function isChatAbortMarkerCurrent(marker, entry) {
    if (marker === undefined) {
        return false;
    }
    return !entry || marker.sequence >= entry.registeredSequence;
}
function createChatRunRecordStore() {
    const runs = new Map();
    const getOrCreate = (runId) => {
        const existing = runs.get(runId);
        if (existing) {
            return existing;
        }
        const record = {};
        runs.set(runId, record);
        return record;
    };
    const releaseIfEmpty = (runId) => {
        const record = runs.get(runId);
        if (!record || Object.keys(record).length > 0) {
            return;
        }
        runs.delete(runId);
    };
    return { runs, getOrCreate, releaseIfEmpty };
}
function internalChatRunRecord(record) {
    return record;
}
function clearPendingLiveTextFlushes(record) {
    const internal = internalChatRunRecord(record);
    for (const pending of Object.values(internal.pendingTextFlushes ?? {})) {
        clearTimeout(pending.timer);
    }
    delete internal.pendingTextFlushes;
}
function createChatRunRegistryForStore(store) {
    const add = (sessionId, entry) => {
        const registeredEntry = createChatRunEntry(entry);
        const record = store.getOrCreate(sessionId);
        const queue = record.registrations;
        if (queue) {
            queue.push(registeredEntry);
        }
        else {
            record.registrations = [registeredEntry];
        }
    };
    const peek = (sessionId) => store.runs.get(sessionId)?.registrations?.[0];
    const shift = (sessionId) => {
        const record = store.runs.get(sessionId);
        if (!record) {
            return undefined;
        }
        const queue = record.registrations;
        if (!queue || queue.length === 0) {
            return undefined;
        }
        const entry = queue.shift();
        if (!queue.length) {
            delete record.registrations;
            store.releaseIfEmpty(sessionId);
        }
        return entry;
    };
    const remove = (sessionId, clientRunId, sessionKey) => {
        const record = store.runs.get(sessionId);
        if (!record) {
            return undefined;
        }
        const queue = record.registrations;
        if (!queue || queue.length === 0) {
            return undefined;
        }
        const idx = queue.findIndex((entry) => entry.clientRunId === clientRunId && (sessionKey ? entry.sessionKey === sessionKey : true));
        if (idx < 0) {
            return undefined;
        }
        const [entry] = queue.splice(idx, 1);
        if (!queue.length) {
            delete record.registrations;
            store.releaseIfEmpty(sessionId);
        }
        return entry;
    };
    return { add, peek, shift, remove };
}
/** Create the single record map used by Gateway chat-run runtime state. */
export function createChatRunState() {
    const store = createChatRunRecordStore();
    const registry = createChatRunRegistryForStore(store);
    const toolEventRecipients = createToolEventRecipientRegistryForStore(store);
    const recordProgressEvent = (runId, event, mode) => {
        const progressSnapshot = updateChatRunProgressSnapshot(store.runs.get(runId)?.progressSnapshot, event, mode);
        if (progressSnapshot) {
            store.getOrCreate(runId).progressSnapshot = progressSnapshot;
        }
    };
    const clearRun = (runId) => {
        const record = store.runs.get(runId);
        if (!record) {
            return;
        }
        delete record.rawBuffer;
        delete record.buffer;
        delete record.bufferProjection;
        delete record.planSnapshot;
        delete record.progressSnapshot;
        delete record.bufferUpdatedAt;
        delete record.deltaSentAt;
        delete record.assistantScope;
        delete record.managedMediaUrls;
        delete record.deltaLastBroadcastText;
        clearPendingLiveTextFlushes(record);
        delete record.agentText;
        store.releaseIfEmpty(runId);
    };
    const clear = () => {
        for (const record of store.runs.values()) {
            clearPendingLiveTextFlushes(record);
        }
        store.runs.clear();
    };
    const resolveBuffer = (runId, options) => {
        const record = store.runs.get(runId);
        if (!record) {
            return projectLiveAssistantBufferedText("");
        }
        const rawText = record.rawBuffer;
        if (rawText === undefined) {
            return projectLiveAssistantBufferedText(record.buffer ?? "");
        }
        if (!options?.final &&
            record.bufferProjection?.source === rawText &&
            record.buffer !== undefined) {
            return {
                text: record.buffer,
                suppress: record.bufferProjection.suppress,
            };
        }
        // Protected blocks and directive tags can span delta frames, so the
        // projection cache belongs to the complete merged raw buffer.
        const normalizedText = normalizeLiveAssistantBufferedText(rawText, {
            ...options,
            managedMediaUrls: record.managedMediaUrls ? [...record.managedMediaUrls] : undefined,
        });
        const projected = projectLiveAssistantBufferedText(normalizedText);
        // A terminal read releases ambiguous directive prefixes as ordinary text;
        // caching it would expose that prefix again if a late live reader races cleanup.
        if (!options?.final) {
            record.buffer = projected.text;
            record.bufferProjection = { source: rawText, suppress: projected.suppress };
        }
        return projected;
    };
    return {
        runs: store.runs,
        registry,
        toolEventRecipients,
        getOrCreate: store.getOrCreate,
        resolveBuffer,
        hasAbortMarker: (runId) => store.runs.get(runId)?.abortMarker !== undefined,
        deleteAbortMarker: (runId) => {
            const record = store.runs.get(runId);
            if (!record) {
                return;
            }
            delete record.abortMarker;
            store.releaseIfEmpty(runId);
        },
        recordProgressEvent,
        clearRun,
        clear,
    };
}
const TOOL_EVENT_RECIPIENT_TTL_MS = 10 * 60 * 1000;
const TOOL_EVENT_RECIPIENT_FINAL_GRACE_MS = 30 * 1000;
/** Create the broad sessions.changed subscriber registry. */
export function createSessionEventSubscriberRegistry(isConnectionActive) {
    const connIds = new Set();
    const empty = new Set();
    return {
        subscribe: (connId) => {
            const normalized = connId.trim();
            if (!normalized || isConnectionActive?.(normalized) === false) {
                return;
            }
            connIds.add(normalized);
        },
        unsubscribe: (connId) => {
            const normalized = connId.trim();
            if (!normalized) {
                return;
            }
            connIds.delete(normalized);
        },
        getAll: () => (connIds.size > 0 ? connIds : empty),
    };
}
/** Create the per-session message subscriber registry. */
export function createSessionMessageSubscriberRegistry(isConnectionActive) {
    const sessionToConnIds = new Map();
    // The final state after overlapping replays settles to their latest success
    // or the original committed base; failed provisionals cannot leave ghosts.
    // Its keys double as the per-connection reverse index for unsubscribeAll.
    const connToSessionRecency = new Map();
    const provisionalSubscriptions = new Map();
    const approvalSessionToConnIds = new Map();
    const connToApprovalSessionKeys = new Map();
    const changeListeners = new Set();
    const empty = new Set();
    let subscriptionSequence = 0;
    const normalize = (value) => value.trim();
    const setMessageSubscription = (connId, sessionKey, subscribed) => {
        const connIds = sessionToConnIds.get(sessionKey);
        const wasSubscribed = connIds?.has(connId) === true;
        if (subscribed) {
            const nextConnIds = connIds ?? new Set();
            nextConnIds.add(connId);
            sessionToConnIds.set(sessionKey, nextConnIds);
            if (!wasSubscribed) {
                for (const listener of changeListeners) {
                    listener(sessionKey);
                }
            }
            return;
        }
        connIds?.delete(connId);
        if (connIds?.size === 0) {
            sessionToConnIds.delete(sessionKey);
        }
        if (wasSubscribed) {
            for (const listener of changeListeners) {
                listener(sessionKey);
            }
        }
    };
    const setApprovalSubscription = (connId, sessionKey, subscribed) => {
        const connIds = approvalSessionToConnIds.get(sessionKey);
        const sessionKeys = connToApprovalSessionKeys.get(connId);
        if (subscribed) {
            const nextConnIds = connIds ?? new Set();
            nextConnIds.add(connId);
            approvalSessionToConnIds.set(sessionKey, nextConnIds);
            const nextSessionKeys = sessionKeys ?? new Set();
            nextSessionKeys.add(sessionKey);
            connToApprovalSessionKeys.set(connId, nextSessionKeys);
            return;
        }
        connIds?.delete(connId);
        if (connIds?.size === 0) {
            approvalSessionToConnIds.delete(sessionKey);
        }
        sessionKeys?.delete(sessionKey);
        if (sessionKeys?.size === 0) {
            connToApprovalSessionKeys.delete(connId);
        }
    };
    const registry = {
        subscribe: (connId, sessionKey, opts) => {
            const normalizedConnId = normalize(connId);
            const normalizedSessionKey = normalize(sessionKey);
            if (!normalizedConnId ||
                !normalizedSessionKey ||
                isConnectionActive?.(normalizedConnId) === false) {
                return undefined;
            }
            const hadApprovals = approvalSessionToConnIds.get(normalizedSessionKey)?.has(normalizedConnId) ?? false;
            const recency = connToSessionRecency.get(normalizedConnId) ?? new Map();
            const previousRecency = recency.get(normalizedSessionKey);
            const states = provisionalSubscriptions.get(normalizedConnId) ?? new Map();
            const state = states.get(normalizedSessionKey) ?? {
                base: previousRecency,
                baseApprovals: hadApprovals,
                active: true,
                inflight: 0,
                lastSuccess: undefined,
                lastSuccessApprovals: undefined,
            };
            state.inflight += 1;
            states.set(normalizedSessionKey, state);
            provisionalSubscriptions.set(normalizedConnId, states);
            subscriptionSequence += 1;
            const provisionalRecency = subscriptionSequence;
            setMessageSubscription(normalizedConnId, normalizedSessionKey, true);
            recency.set(normalizedSessionKey, provisionalRecency);
            connToSessionRecency.set(normalizedConnId, recency);
            setApprovalSubscription(normalizedConnId, normalizedSessionKey, opts?.includeApprovals === true);
            let settled = false;
            const settle = (succeeded) => {
                if (settled || !state.active) {
                    return;
                }
                settled = true;
                if (succeeded) {
                    if (provisionalRecency >= (state.lastSuccess ?? -Infinity)) {
                        state.lastSuccess = provisionalRecency;
                        state.lastSuccessApprovals = opts?.includeApprovals === true;
                    }
                }
                state.inflight -= 1;
                if (state.inflight > 0) {
                    return;
                }
                const committedRecency = state.lastSuccess ?? state.base;
                if (committedRecency === undefined) {
                    recency.delete(normalizedSessionKey);
                    setMessageSubscription(normalizedConnId, normalizedSessionKey, false);
                    setApprovalSubscription(normalizedConnId, normalizedSessionKey, false);
                }
                else {
                    recency.set(normalizedSessionKey, committedRecency);
                    setMessageSubscription(normalizedConnId, normalizedSessionKey, true);
                    setApprovalSubscription(normalizedConnId, normalizedSessionKey, state.lastSuccessApprovals ?? state.baseApprovals);
                }
                if (recency.size === 0) {
                    connToSessionRecency.delete(normalizedConnId);
                }
                states.delete(normalizedSessionKey);
                if (states.size === 0) {
                    provisionalSubscriptions.delete(normalizedConnId);
                }
            };
            const rollback = (() => settle(false));
            rollback.commit = () => settle(true);
            if (!opts?.provisional) {
                rollback.commit();
                return undefined;
            }
            return rollback;
        },
        unsubscribe: (connId, sessionKey) => {
            const normalizedConnId = normalize(connId);
            const normalizedSessionKey = normalize(sessionKey);
            if (!normalizedConnId || !normalizedSessionKey) {
                return;
            }
            const states = provisionalSubscriptions.get(normalizedConnId);
            const state = states?.get(normalizedSessionKey);
            if (state) {
                state.active = false;
                states?.delete(normalizedSessionKey);
                if (states?.size === 0) {
                    provisionalSubscriptions.delete(normalizedConnId);
                }
            }
            setMessageSubscription(normalizedConnId, normalizedSessionKey, false);
            const recency = connToSessionRecency.get(normalizedConnId);
            if (recency) {
                recency.delete(normalizedSessionKey);
                if (recency.size === 0) {
                    connToSessionRecency.delete(normalizedConnId);
                }
            }
            const approvalConnIds = approvalSessionToConnIds.get(normalizedSessionKey);
            if (approvalConnIds) {
                approvalConnIds.delete(normalizedConnId);
                if (approvalConnIds.size === 0) {
                    approvalSessionToConnIds.delete(normalizedSessionKey);
                }
            }
            const approvalSessionKeys = connToApprovalSessionKeys.get(normalizedConnId);
            if (approvalSessionKeys) {
                approvalSessionKeys.delete(normalizedSessionKey);
                if (approvalSessionKeys.size === 0) {
                    connToApprovalSessionKeys.delete(normalizedConnId);
                }
            }
        },
        unsubscribeAll: (connId) => {
            const normalizedConnId = normalize(connId);
            if (!normalizedConnId) {
                return;
            }
            const states = provisionalSubscriptions.get(normalizedConnId);
            for (const state of states?.values() ?? []) {
                state.active = false;
            }
            provisionalSubscriptions.delete(normalizedConnId);
            const sessionKeys = connToSessionRecency.get(normalizedConnId);
            if (!sessionKeys) {
                return;
            }
            for (const sessionKey of sessionKeys.keys()) {
                setMessageSubscription(normalizedConnId, sessionKey, false);
            }
            connToSessionRecency.delete(normalizedConnId);
            const approvalSessionKeys = connToApprovalSessionKeys.get(normalizedConnId);
            for (const sessionKey of approvalSessionKeys ?? []) {
                const connIds = approvalSessionToConnIds.get(sessionKey);
                connIds?.delete(normalizedConnId);
                if (connIds?.size === 0) {
                    approvalSessionToConnIds.delete(sessionKey);
                }
            }
            connToApprovalSessionKeys.delete(normalizedConnId);
        },
        get: (sessionKey) => {
            const normalizedSessionKey = normalize(sessionKey);
            if (!normalizedSessionKey) {
                return empty;
            }
            return sessionToConnIds.get(normalizedSessionKey) ?? empty;
        },
        getApprovals: (sessionKey) => {
            const normalizedSessionKey = normalize(sessionKey);
            if (!normalizedSessionKey) {
                return empty;
            }
            return approvalSessionToConnIds.get(normalizedSessionKey) ?? empty;
        },
        onChange: (listener) => {
            changeListeners.add(listener);
            return () => changeListeners.delete(listener);
        },
    };
    return registry;
}
function createToolEventRecipientRegistryForStore(store) {
    const prune = () => {
        if (store.runs.size === 0) {
            return;
        }
        const now = Date.now();
        for (const [runId, record] of store.runs) {
            const entry = record.toolRecipient;
            if (!entry) {
                continue;
            }
            const cutoff = entry.finalizedAt
                ? entry.finalizedAt + TOOL_EVENT_RECIPIENT_FINAL_GRACE_MS
                : entry.updatedAt + TOOL_EVENT_RECIPIENT_TTL_MS;
            if (now >= cutoff) {
                delete record.toolRecipient;
                store.releaseIfEmpty(runId);
            }
        }
    };
    const add = (runId, connId) => {
        if (!runId || !connId) {
            return;
        }
        const now = Date.now();
        const record = store.getOrCreate(runId);
        const existing = record.toolRecipient;
        if (existing) {
            existing.connIds.add(connId);
            existing.updatedAt = now;
        }
        else {
            record.toolRecipient = {
                connIds: new Set([connId]),
                updatedAt: now,
            };
        }
        prune();
    };
    const get = (runId) => {
        const entry = store.runs.get(runId)?.toolRecipient;
        if (!entry) {
            return undefined;
        }
        entry.updatedAt = Date.now();
        prune();
        return entry.connIds;
    };
    const markFinal = (runId) => {
        const entry = store.runs.get(runId)?.toolRecipient;
        if (!entry) {
            return;
        }
        entry.finalizedAt = Date.now();
        prune();
    };
    return { add, get, markFinal };
}
