// Process-local registry for model-proposed follow-up tasks.
import { randomUUID } from "node:crypto";
const MAX_TASK_SUGGESTIONS = 100;
const MAX_TASK_SUGGESTION_RETAINED_BYTES = 2 * 1024 * 1024;
const suggestions = new Map();
let retainedSuggestionBytes = 0;
function retainedBytesForSuggestion(suggestion) {
    // Account for one array delimiter per record. Keeping one extra byte free
    // covers the surrounding brackets in the list response.
    return Buffer.byteLength(JSON.stringify(suggestion)) + 1;
}
function planTaskSuggestionEvictions(suggestionBytes) {
    let projectedCount = suggestions.size + 1;
    let projectedBytes = retainedSuggestionBytes + suggestionBytes + 1;
    const planned = [];
    // Accepted replay is best-effort and evicted before unseen pending work;
    // completed entries must not displace suggestions awaiting operator action.
    for (const status of ["dismissed", "accepted", "pending"]) {
        for (const [taskId, record] of suggestions) {
            if (projectedCount <= MAX_TASK_SUGGESTIONS &&
                projectedBytes <= MAX_TASK_SUGGESTION_RETAINED_BYTES) {
                return planned;
            }
            if (record.status !== status) {
                continue;
            }
            planned.push([taskId, record]);
            projectedCount -= 1;
            projectedBytes -= retainedBytesForSuggestion(record.suggestion);
        }
    }
    return projectedCount <= MAX_TASK_SUGGESTIONS &&
        projectedBytes <= MAX_TASK_SUGGESTION_RETAINED_BYTES
        ? planned
        : null;
}
/** Records one suggestion without starting work. IDs intentionally vanish on restart. */
export function createTaskSuggestion(params) {
    const suggestion = {
        id: `task_${randomUUID()}`,
        title: params.title.trim(),
        prompt: params.prompt.trim(),
        tldr: params.tldr.trim(),
        cwd: params.cwd,
        sessionKey: params.sessionKey,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        createdAt: Date.now(),
    };
    const suggestionBytes = retainedBytesForSuggestion(suggestion);
    const plannedEvictions = planTaskSuggestionEvictions(suggestionBytes);
    if (!plannedEvictions) {
        return { status: "full" };
    }
    const evictedPendingSuggestions = [];
    // Commit only a complete plan; failed admissions must not discard state.
    for (const [taskId, record] of plannedEvictions) {
        retainedSuggestionBytes -= retainedBytesForSuggestion(record.suggestion);
        suggestions.delete(taskId);
        if (record.status === "pending") {
            evictedPendingSuggestions.push(record.suggestion);
        }
    }
    suggestions.set(suggestion.id, { status: "pending", suggestion });
    retainedSuggestionBytes += suggestionBytes;
    return { status: "created", suggestion, evictedPendingSuggestions };
}
/** Lists newest suggestions first, optionally scoped to their source chat. */
export function listTaskSuggestions(params) {
    return [...suggestions.values()]
        .filter((record) => record.status === "pending")
        .map((record) => record.suggestion)
        .filter((suggestion) => (!params.sessionKey || suggestion.sessionKey === params.sessionKey) &&
        (!params.agentId || suggestion.agentId === params.agentId))
        .toReversed();
}
/** Returns the authoritative source session before task-id-only authorization. */
export function getTaskSuggestion(taskId) {
    return suggestions.get(taskId)?.suggestion;
}
/** Claims one suggestion before any privileged worktree/session side effects begin. */
export function beginTaskSuggestionAcceptance(taskId) {
    const record = suggestions.get(taskId);
    if (!record) {
        return { status: "missing" };
    }
    if (record.status === "accepted") {
        return { status: "accepted", sessionKey: record.sessionKey };
    }
    if (record.status !== "pending") {
        return { status: record.status };
    }
    suggestions.set(taskId, { status: "accepting", suggestion: record.suggestion });
    return { status: "claimed", suggestion: record.suggestion };
}
/** Restores a claim when session creation fails before an acceptance result exists. */
export function cancelTaskSuggestionAcceptance(taskId) {
    const record = suggestions.get(taskId);
    if (record?.status === "accepting") {
        suggestions.set(taskId, { status: "pending", suggestion: record.suggestion });
        return record.suggestion;
    }
    return undefined;
}
/** Retires a claimed suggestion when partial side effects cannot be rolled back safely. */
export function abandonTaskSuggestionAcceptance(taskId) {
    const record = suggestions.get(taskId);
    if (record?.status !== "accepting") {
        return false;
    }
    suggestions.set(taskId, { status: "dismissed", suggestion: record.suggestion });
    return true;
}
/** Retains the created session key so retries return the same accepted task. */
export function completeTaskSuggestionAcceptance(taskId, sessionKey) {
    const record = suggestions.get(taskId);
    if (record?.status === "accepting") {
        suggestions.set(taskId, { status: "accepted", suggestion: record.suggestion, sessionKey });
    }
}
/** Dismisses only a pending suggestion; accepted or in-flight tasks stay immutable. */
export function dismissTaskSuggestion(taskId) {
    const record = suggestions.get(taskId);
    if (record?.status !== "pending") {
        return false;
    }
    suggestions.set(taskId, { status: "dismissed", suggestion: record.suggestion });
    return true;
}
