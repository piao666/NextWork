// Tracks session metadata mutations made by command handlers during a turn.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
const commandSessionMetadataChanges = new WeakMap();
function addChange(target, change) {
    const changes = commandSessionMetadataChanges.get(target) ?? [];
    if (!changes.some((candidate) => candidate.sessionKey === change.sessionKey &&
        candidate.agentId === change.agentId &&
        candidate.reason === change.reason)) {
        changes.push(change);
    }
    commandSessionMetadataChanges.set(target, changes);
}
export function markCommandSessionMetadataChanged(params) {
    const sessionKey = normalizeOptionalString(params.sessionKey);
    if (!sessionKey) {
        return;
    }
    const change = {
        sessionKey,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        reason: "command-metadata",
    };
    const targets = new Set();
    if (params.rootCtx && typeof params.rootCtx === "object") {
        targets.add(params.rootCtx);
    }
    if (params.ctx && typeof params.ctx === "object") {
        targets.add(params.ctx);
    }
    for (const target of targets) {
        addChange(target, change);
    }
}
export function takeCommandSessionMetadataChanges(target) {
    const changes = commandSessionMetadataChanges.get(target);
    commandSessionMetadataChanges.delete(target);
    return changes && changes.length > 0 ? changes : undefined;
}
export function takeCommandSessionMetadataChangesFromTargets(targets) {
    const changes = [];
    const seen = new Set();
    for (const target of new Set(targets)) {
        for (const change of takeCommandSessionMetadataChanges(target) ?? []) {
            const key = JSON.stringify([change.sessionKey, change.agentId ?? null, change.reason]);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            changes.push(change);
        }
    }
    return changes.length > 0 ? changes : undefined;
}
