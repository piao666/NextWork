// Lightweight in-memory queue for human-readable system events that should be
// prefixed to the next prompt. We intentionally avoid persistence to keep
// events ephemeral. Events are session-scoped and require an explicit key.
import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { channelRouteDedupeKey } from "../plugin-sdk/channel-route.js";
import { resolveGlobalMap } from "../shared/global-singleton.js";
import { mergeDeliveryContext, normalizeDeliveryContext, } from "../utils/delivery-context.shared.js";
import { generateSecureUuid } from "./secure-random.js";
import { cloneSystemEventOwner, recordSystemEventOwner, resolveSystemEventOptionsOwnerAgentId, resolveSystemEventOwnerAgentId, } from "./system-event-ownership.js";
const MAX_EVENTS = 20;
const SYSTEM_EVENT_QUEUES_KEY = Symbol.for("openclaw.systemEvents.queues");
const queues = resolveGlobalMap(SYSTEM_EVENT_QUEUES_KEY, "close-and-restart");
function requireSessionKey(key) {
    const trimmed = normalizeOptionalString(key) ?? "";
    if (!trimmed) {
        throw new Error("system events require a sessionKey");
    }
    return trimmed;
}
function normalizeContextKey(key) {
    return normalizeOptionalLowercaseString(key) ?? null;
}
function getSessionQueue(sessionKey) {
    return queues.get(requireSessionKey(sessionKey));
}
function getOrCreateSessionQueue(sessionKey) {
    const key = requireSessionKey(sessionKey);
    const existing = queues.get(key);
    if (existing) {
        return existing;
    }
    const created = {
        queue: [],
        lastContextKey: null,
    };
    queues.set(key, created);
    return created;
}
function cloneSystemEvent(event) {
    const clone = {
        ...event,
        ...(event.deliveryContext ? { deliveryContext: { ...event.deliveryContext } } : {}),
    };
    cloneSystemEventOwner(event, clone);
    return clone;
}
export function isSystemEventContextChanged(sessionKey, contextKey) {
    const existing = getSessionQueue(sessionKey);
    const normalized = normalizeContextKey(contextKey);
    return normalized !== (existing?.lastContextKey ?? null);
}
function findDuplicateInQueue(queue, text, contextKey, deliveryContext, ownerAgentId) {
    const incoming = { text, contextKey, deliveryContext, ownerAgentId };
    if (contextKey === null) {
        const last = queue[queue.length - 1];
        return last ? isDuplicateSystemEvent(last, incoming) : false;
    }
    return queue.some((event) => isDuplicateSystemEvent(event, incoming));
}
export function enqueueSystemEventEntry(text, options) {
    return enqueueOwnedSystemEventEntry(text, options);
}
function enqueueOwnedSystemEventEntry(text, options, receiptOptions) {
    if (options.replace) {
        return replaceSystemEventEntry(text, options);
    }
    const key = requireSessionKey(options.sessionKey);
    const entry = getOrCreateSessionQueue(key);
    const cleaned = text.trim();
    if (!cleaned) {
        return null;
    }
    const normalizedContextKey = normalizeContextKey(options.contextKey);
    const normalizedDeliveryContext = normalizeDeliveryContext(options.deliveryContext);
    const normalizedOwnerAgentId = resolveSystemEventOptionsOwnerAgentId(options);
    if (receiptOptions?.allowDuplicate !== true &&
        findDuplicateInQueue(entry.queue, cleaned, normalizedContextKey, normalizedDeliveryContext, normalizedOwnerAgentId)) {
        return null;
    }
    if (normalizedContextKey !== null) {
        entry.lastContextKey = normalizedContextKey;
    }
    const event = {
        id: generateSecureUuid(),
        text: cleaned,
        ts: Date.now(),
        contextKey: normalizedContextKey,
        deliveryContext: normalizedDeliveryContext,
    };
    recordSystemEventOwner(event, normalizedOwnerAgentId);
    entry.queue.push(event);
    if (entry.queue.length > MAX_EVENTS) {
        entry.queue.shift();
    }
    return cloneSystemEvent(event);
}
export function enqueueSystemEvent(text, options) {
    return enqueueSystemEventEntry(text, options) !== null;
}
/** Enqueues one occurrence and returns one-use removal ownership for its UUID. */
export function enqueueSystemEventWithReceipt(text, options, receiptOptions) {
    const event = enqueueOwnedSystemEventEntry(text, options, receiptOptions);
    if (!event) {
        return null;
    }
    const sessionKey = requireSessionKey(options.sessionKey);
    return () => consumeSelectedSystemEventEntries(sessionKey, [event]).length > 0;
}
export function drainSystemEventEntries(sessionKey) {
    const key = requireSessionKey(sessionKey);
    const entry = getSessionQueue(key);
    if (!entry || entry.queue.length === 0) {
        return [];
    }
    const out = entry.queue.map(cloneSystemEvent);
    entry.queue.length = 0;
    entry.lastContextKey = null;
    queues.delete(key);
    return out;
}
function areDeliveryContextsEqual(left, right) {
    if (!left && !right) {
        return true;
    }
    if (!left || !right) {
        return false;
    }
    return channelRouteDedupeKey(left) === channelRouteDedupeKey(right);
}
function replaceSystemEventEntry(text, options) {
    const key = requireSessionKey(options.sessionKey);
    const entry = getOrCreateSessionQueue(key);
    const cleaned = text.trim();
    if (!cleaned) {
        return null;
    }
    const normalizedContextKey = normalizeContextKey(options.contextKey);
    if (normalizedContextKey === null) {
        throw new Error("replaced system events require a contextKey");
    }
    const normalizedDeliveryContext = normalizeDeliveryContext(options.deliveryContext);
    const normalizedOwnerAgentId = resolveSystemEventOptionsOwnerAgentId(options);
    const matching = entry.queue.filter((event) => (event.contextKey ?? null) === normalizedContextKey &&
        resolveSystemEventOwnerAgentId(event) === normalizedOwnerAgentId &&
        areDeliveryContextsEqual(event.deliveryContext, normalizedDeliveryContext));
    if (matching.length === 1 && matching[0]?.text === cleaned) {
        return null;
    }
    // One keyed source owns one queue slot. Moving a replacement to the end keeps
    // event ordering current without allowing repeated updates to evict other sources.
    entry.queue = entry.queue.filter((event) => (event.contextKey ?? null) !== normalizedContextKey ||
        resolveSystemEventOwnerAgentId(event) !== normalizedOwnerAgentId ||
        !areDeliveryContextsEqual(event.deliveryContext, normalizedDeliveryContext));
    const event = {
        id: generateSecureUuid(),
        text: cleaned,
        ts: Date.now(),
        contextKey: normalizedContextKey,
        deliveryContext: normalizedDeliveryContext,
    };
    recordSystemEventOwner(event, normalizedOwnerAgentId);
    entry.queue.push(event);
    if (entry.queue.length > MAX_EVENTS) {
        entry.queue.shift();
    }
    entry.lastContextKey = normalizedContextKey;
    return cloneSystemEvent(event);
}
function isDuplicateSystemEvent(existing, incoming) {
    return (existing.text === incoming.text &&
        (existing.contextKey ?? null) === (incoming.contextKey ?? null) &&
        resolveSystemEventOwnerAgentId(existing) === incoming.ownerAgentId &&
        areDeliveryContextsEqual(existing.deliveryContext, incoming.deliveryContext));
}
function areLegacySystemEventsEqual(left, right) {
    return (left.text === right.text &&
        left.ts === right.ts &&
        (left.contextKey ?? null) === (right.contextKey ?? null) &&
        resolveSystemEventOwnerAgentId(left) === resolveSystemEventOwnerAgentId(right) &&
        areDeliveryContextsEqual(left.deliveryContext, right.deliveryContext));
}
function matchesConsumedSystemEvent(queued, consumed) {
    if (consumed.id !== undefined) {
        // Queue-owned IDs govern modern consumption; only legacy ID-less snapshots use structure.
        return queued.id === consumed.id;
    }
    return areLegacySystemEventsEqual(queued, consumed);
}
function resetQueueState(key, entry) {
    if (entry.queue.length === 0) {
        entry.lastContextKey = null;
        queues.delete(key);
        return;
    }
    for (let index = entry.queue.length - 1; index >= 0; index -= 1) {
        const contextKey = expectDefined(entry.queue[index], "queue entry at index").contextKey ?? null;
        if (contextKey !== null) {
            entry.lastContextKey = contextKey;
            return;
        }
    }
    entry.lastContextKey = null;
}
export function consumeSystemEventEntries(sessionKey, consumedEntries) {
    const key = requireSessionKey(sessionKey);
    const entry = getSessionQueue(key);
    if (!entry || entry.queue.length === 0 || consumedEntries.length === 0) {
        return [];
    }
    if (consumedEntries.length > entry.queue.length ||
        !consumedEntries.every((event, index) => matchesConsumedSystemEvent(expectDefined(entry.queue[index], "queue entry at index"), event))) {
        // A keyed replacement may remove one inspected entry while a prompt is in flight.
        // Consume the unchanged inspected entries so unrelated work is not replayed,
        // while leaving the replacement and all newly queued entries intact.
        return consumeSelectedSystemEventEntries(key, consumedEntries);
    }
    const removed = entry.queue.splice(0, consumedEntries.length).map(cloneSystemEvent);
    resetQueueState(key, entry);
    return removed;
}
export function consumeSelectedSystemEventEntries(sessionKey, consumedEntries) {
    const key = requireSessionKey(sessionKey);
    const entry = getSessionQueue(key);
    if (!entry || entry.queue.length === 0 || consumedEntries.length === 0) {
        return [];
    }
    const removed = [];
    for (const consumed of consumedEntries) {
        const index = entry.queue.findIndex((event) => matchesConsumedSystemEvent(event, consumed));
        if (index === -1) {
            continue;
        }
        const [event] = entry.queue.splice(index, 1);
        if (event) {
            removed.push(cloneSystemEvent(event));
        }
    }
    resetQueueState(key, entry);
    return removed;
}
export function drainSystemEvents(sessionKey) {
    return drainSystemEventEntries(sessionKey).map((event) => event.text);
}
export function peekSystemEventEntries(sessionKey) {
    return getSessionQueue(sessionKey)?.queue.map(cloneSystemEvent) ?? [];
}
export function peekSystemEvents(sessionKey) {
    return peekSystemEventEntries(sessionKey).map((event) => event.text);
}
export function hasSystemEvents(sessionKey) {
    return (getSessionQueue(sessionKey)?.queue.length ?? 0) > 0;
}
export function resolveSystemEventDeliveryContext(events) {
    let resolved;
    for (const event of events) {
        resolved = mergeDeliveryContext(event.deliveryContext, resolved);
    }
    return resolved;
}
export function resetSystemEventsForTest() {
    queues.clear();
}
