import { isDeepStrictEqual } from "node:util";
import { formatErrorMessage } from "../../infra/errors.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { resolveAccessStorePath, loadSessionEntry, listSessionEntriesCore, patchSessionEntryCore, resolveSessionEntryFromStore, } from "./session-accessor.entry.js";
import { applySessionEntryLifecycleMutation } from "./session-accessor.lifecycle.js";
import { recordInboundSessionMeta, updateSessionLastRoute, } from "./session-accessor.sqlite-entry.js";
import { forkSessionEntryFromParentTarget, forkSessionTranscriptFromParent, resolveSessionParentForkDecision, } from "./session-accessor.sqlite-parent-session.js";
import { appendTranscriptEvent } from "./session-accessor.sqlite-transcript-write.js";
import { normalizeStoreSessionKey } from "./store-entry.js";
import { createSessionTranscriptHeader } from "./transcript-header.js";
export async function forkSessionFromParentTranscript(params) {
    return await forkSessionTranscriptFromParent(params);
}
export { forkSessionEntryFromParentTarget, recordInboundSessionMeta, resolveSessionParentForkDecision, updateSessionLastRoute, };
/**
 * Creates or updates one session entry and initializes its transcript header as
 * one SQLite-backed lifecycle operation. Callers do not compose row creation,
 * transcript initialization, rollback, and normalized session identity.
 */
export async function createSessionEntryWithTranscript(scope, createEntry, options = {}) {
    const storePath = resolveAccessStorePath(scope);
    const agentId = scope.agentId ?? resolveAgentIdFromSessionKey(scope.sessionKey);
    const store = Object.fromEntries(listSessionEntriesCore({ agentId, storePath }).map(({ sessionKey, entry }) => [
        sessionKey,
        entry,
    ]));
    const resolved = resolveSessionEntryFromStore({ store, sessionKey: scope.sessionKey });
    const created = await createEntry({
        existingEntry: resolved.existing ? { ...resolved.existing } : undefined,
        sessionEntries: cloneSessionEntries(store),
    });
    if (!created.ok) {
        return { ok: false, error: created.error, phase: "entry" };
    }
    try {
        await appendTranscriptEvent({
            agentId,
            sessionId: created.entry.sessionId,
            sessionKey: resolved.normalizedKey,
            storePath,
        }, createSessionTranscriptHeader({ cwd: options.cwd, sessionId: created.entry.sessionId }), options.commitGuard ? { beforeCommitInTransaction: options.commitGuard } : undefined);
    }
    catch (err) {
        // Preserve authority errors from the commit guard instead of projecting
        // them as transcript failures at the Gateway boundary.
        options.commitGuard?.();
        return {
            ok: false,
            error: formatErrorMessage(err),
            phase: "transcript",
        };
    }
    const entry = created.entry;
    await applySessionEntryLifecycleMutation({
        agentId,
        storePath,
        removals: resolved.legacyKeys.map((sessionKey) => ({ sessionKey })),
        upserts: [{ sessionKey: resolved.normalizedKey, entry }],
        skipMaintenance: true,
        ...(options.commitGuard ? { beforeCommitInTransaction: options.commitGuard } : {}),
    });
    return { ok: true, entry, sessionFile: resolved.normalizedKey };
}
export function cloneSessionEntries(store) {
    return Object.fromEntries(Object.entries(store).map(([sessionKey, entry]) => [sessionKey, { ...entry }]));
}
function collectSessionEntryKeys(...entries) {
    const keys = new Set();
    for (const entry of entries) {
        for (const key of Object.keys(entry)) {
            keys.add(key);
        }
    }
    return [...keys];
}
function sessionEntryFieldEqual(left, right) {
    return Object.is(left, right) || isDeepStrictEqual(left, right);
}
function sessionEntryFieldUnset(hasValue, value) {
    return !hasValue || value === undefined;
}
function sessionEntryFieldUnchanged(params) {
    const { leftHasValue, leftValue, rightHasValue, rightValue } = params;
    if (sessionEntryFieldUnset(leftHasValue, leftValue) &&
        sessionEntryFieldUnset(rightHasValue, rightValue)) {
        return true;
    }
    return leftHasValue === rightHasValue && sessionEntryFieldEqual(leftValue, rightValue);
}
// Background activity can mutate non-identity fields after the initialization
// snapshot. Carry forward only same-session changes; the prepared entry still
// wins for any field it explicitly modified relative to the snapshot. This
// preserves heartbeat/delivery/context metadata without resurrecting fields that
// a reset intentionally cleared or carrying old-session metadata into /new.
export function mergeConcurrentReplySessionMetadata(params) {
    const { currentEntry, preparedEntry, snapshotEntry } = params;
    if (!snapshotEntry || preparedEntry.sessionId !== snapshotEntry.sessionId) {
        return preparedEntry;
    }
    const merged = { ...preparedEntry };
    const mergedFields = merged;
    for (const key of collectSessionEntryKeys(currentEntry, preparedEntry, snapshotEntry)) {
        const currentHasValue = Object.hasOwn(currentEntry, key);
        const snapshotHasValue = Object.hasOwn(snapshotEntry, key);
        const preparedHasValue = Object.hasOwn(preparedEntry, key);
        const currentValue = currentEntry[key];
        const snapshotValue = snapshotEntry[key];
        const preparedValue = preparedEntry[key];
        const currentChanged = !sessionEntryFieldUnchanged({
            leftHasValue: currentHasValue,
            leftValue: currentValue,
            rightHasValue: snapshotHasValue,
            rightValue: snapshotValue,
        });
        const preparedKeptSnapshot = sessionEntryFieldUnchanged({
            leftHasValue: preparedHasValue,
            leftValue: preparedValue,
            rightHasValue: snapshotHasValue,
            rightValue: snapshotValue,
        });
        if (currentChanged && preparedKeptSnapshot) {
            if (currentHasValue) {
                mergedFields[key] = currentValue;
            }
            else {
                delete mergedFields[key];
            }
        }
    }
    return merged;
}
export function createReplySessionInitializationRevision(params) {
    const { entry } = params;
    if (!entry) {
        return JSON.stringify(null);
    }
    // The guard only rejects a true session-identity rebind. Same-session
    // activity/context writes are merged below; comparing them here would reject
    // before the merge can preserve the concurrent metadata.
    return JSON.stringify({ sessionId: entry.sessionId });
}
export function resolveInitializedReplySessionEntry(params) {
    return params.sessionEntry;
}
/** Updates an existing entry only; returns null when the session is absent. */
export async function updateSessionEntry(scope, update, options = {}) {
    return await patchSessionEntryCore(scope, update, options);
}
/** Resolves one abort target identity without exposing the mutable store. */
export function resolveSessionAbortTarget(scope) {
    const entry = loadSessionEntry(scope);
    if (!entry) {
        return null;
    }
    return {
        entry: { ...entry },
        sessionId: entry.sessionId,
        sessionKey: normalizeStoreSessionKey(scope.sessionKey),
    };
}
/**
 * Resolves, marks, touches, and canonicalizes one abort target entry as a
 * storage-sized operation. Runtime abort side effects remain with callers.
 */
export async function markSessionAbortTarget(params) {
    const resolution = { target: null };
    try {
        const sessionKey = normalizeStoreSessionKey(params.scope.sessionKey);
        const updated = await patchSessionEntryCore(params.scope, (currentEntry) => {
            resolution.target = {
                entry: { ...currentEntry },
                persisted: false,
                sessionId: currentEntry.sessionId,
                sessionKey,
            };
            const entry = {
                ...currentEntry,
                abortedLastRun: true,
                updatedAt: params.now?.() ?? Date.now(),
            };
            applySessionAbortCutoff(entry, params.resolveAbortCutoff?.({
                entry: { ...currentEntry },
                sessionKey,
            }));
            return entry;
        }, {
            replaceEntry: true,
            skipMaintenance: true,
        });
        return updated
            ? {
                entry: { ...updated },
                persisted: true,
                sessionId: updated.sessionId,
                sessionKey,
            }
            : null;
    }
    catch (error) {
        const fallbackTarget = resolution.target;
        if (fallbackTarget) {
            return {
                entry: fallbackTarget.entry,
                persisted: fallbackTarget.persisted,
                sessionId: fallbackTarget.sessionId,
                sessionKey: fallbackTarget.sessionKey,
                persistenceError: formatErrorMessage(error),
            };
        }
        throw error;
    }
}
function applySessionAbortCutoff(entry, cutoff) {
    entry.abortCutoffMessageSid = cutoff?.messageSid;
    entry.abortCutoffTimestamp = cutoff?.timestamp;
}
