import { normalizeAgentId } from "@openclaw/normalization-core/agent-id";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const SYSTEM_EVENT_OWNERSHIP_KEY = Symbol.for("openclaw.systemEvents.ownership");
// The queue is process-global, so duplicated runtime chunks must share its
// object-identity metadata or another agent can consume an owner-marked event.
const { eventOwners, optionOwners } = resolveGlobalSingleton(SYSTEM_EVENT_OWNERSHIP_KEY, () => ({
    eventOwners: new WeakMap(),
    optionOwners: new WeakMap(),
}));
function normalizeOwnerAgentId(agentId) {
    return normalizeOptionalString(agentId) ? normalizeAgentId(agentId) : null;
}
export function withSystemEventOwner(options, agentId) {
    optionOwners.set(options, normalizeAgentId(agentId));
    return options;
}
export function resolveSystemEventOptionsOwnerAgentId(options) {
    return optionOwners.get(options) ?? null;
}
export function recordSystemEventOwner(event, agentId) {
    const normalized = normalizeOwnerAgentId(agentId);
    if (normalized) {
        eventOwners.set(event, normalized);
    }
}
export function cloneSystemEventOwner(source, clone) {
    const ownerAgentId = eventOwners.get(source);
    if (ownerAgentId) {
        eventOwners.set(clone, ownerAgentId);
    }
}
export function resolveSystemEventOwnerAgentId(event) {
    return eventOwners.get(event) ?? null;
}
export function selectAgentSystemEvents(events, agentId) {
    const normalizedAgentId = normalizeAgentId(agentId);
    // Unowned events retain their legacy first-consumer semantics. Owner-marked
    // events stay invisible to other agents sharing the transient global queue.
    return events.filter((event) => {
        const ownerAgentId = resolveSystemEventOwnerAgentId(event);
        return ownerAgentId === null || ownerAgentId === normalizedAgentId;
    });
}
