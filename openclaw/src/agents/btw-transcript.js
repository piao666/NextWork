/**
 * Reads prior session transcript context for `/btw` side-question handoffs.
 */
import { resolveSessionFilePathCore, resolveSessionFilePathOptions, } from "../config/sessions.js";
import { parseSqliteSessionFileMarker } from "../config/sessions/legacy-sqlite-marker.js";
import { listSessionEntriesCore, loadSessionEntry, loadTranscriptEvents, } from "../config/sessions/session-accessor.js";
import { scanSessionTranscriptTree, } from "../config/sessions/transcript-tree.js";
import { diagnosticLogger as diag } from "../logging/diagnostic.js";
import { resolvePreferredSessionKeyForSessionIdMatches } from "../sessions/session-id-resolution.js";
import { buildSessionContext, migrateSessionEntries, } from "./sessions/session-manager.js";
/** Resolves the persisted transcript file for a BTW session handoff. */
export function resolveBtwSessionTranscriptPath(params) {
    try {
        const agentId = params.sessionKey?.split(":")[1];
        const pathOpts = resolveSessionFilePathOptions({
            agentId,
            storePath: params.storePath,
        });
        return resolveSessionFilePathCore(params.sessionId, params.sessionEntry, pathOpts);
    }
    catch (error) {
        diag.debug(`resolveSessionTranscriptPath failed: sessionId=${params.sessionId} err=${String(error)}`);
        return undefined;
    }
}
// Session entries can come from older transcript formats, so id fields are
// narrowed at this boundary before branch reconstruction trusts them.
function readSessionEntryId(entry) {
    const id = entry.id;
    return typeof id === "string" && id.trim().length > 0 ? id : undefined;
}
// Reconstructs the selected branch from leaf to root. Missing links or cycles
// mean the snapshot cannot be trusted, so callers fall back to a safe branch.
function buildSessionBranchEntries(tree, leafId) {
    if (leafId === null) {
        return [];
    }
    if (!leafId) {
        return undefined;
    }
    const branch = [];
    const seen = new Set();
    let currentId = leafId;
    while (currentId) {
        if (seen.has(currentId)) {
            return undefined;
        }
        seen.add(currentId);
        const node = tree.byId.get(currentId);
        if (!node) {
            return undefined;
        }
        if (node.entry.type !== "leaf") {
            branch.push(node.entry.parentId === node.parentId
                ? node.entry
                : { ...node.entry, parentId: node.parentId });
        }
        currentId = node.parentId ?? undefined;
    }
    return branch.toReversed();
}
function isTrailingUserMessage(entry) {
    return (entry?.type === "message" &&
        entry.message?.role === "user");
}
/**
 * Reads prior messages for BTW continuation.
 *
 * When a transcript has fork links, this returns the selected snapshot branch
 * instead of the full file so a resumed agent does not inherit sibling-branch
 * messages.
 */
export async function readBtwTranscriptMessages(params) {
    try {
        const marker = parseSqliteSessionFileMarker(params.sessionFile);
        const completeTarget = Boolean(params.agentId?.trim() &&
            params.sessionId.trim() &&
            params.sessionKey?.trim() &&
            params.storePath?.trim());
        const agentId = completeTarget ? params.agentId : (params.agentId ?? marker?.agentId);
        const sessionId = completeTarget ? params.sessionId : (marker?.sessionId ?? params.sessionId);
        const storePath = completeTarget ? params.storePath : (params.storePath ?? marker?.storePath);
        const markerMatches = marker && !completeTarget
            ? listSessionEntriesCore({
                agentId: marker.agentId,
                storePath: marker.storePath,
            }).filter(({ entry }) => entry.sessionId === marker.sessionId)
            : [];
        const suppliedEntry = marker && params.sessionKey && !completeTarget
            ? loadSessionEntry({
                agentId: marker.agentId,
                sessionKey: params.sessionKey,
                storePath: marker.storePath,
            })
            : undefined;
        if (marker &&
            !completeTarget &&
            params.sessionKey &&
            ((suppliedEntry && suppliedEntry.sessionId !== marker.sessionId) ||
                (!suppliedEntry && markerMatches.length > 0))) {
            return [];
        }
        const sessionKey = completeTarget
            ? params.sessionKey
            : marker
                ? suppliedEntry?.sessionId === marker.sessionId
                    ? params.sessionKey
                    : (resolvePreferredSessionKeyForSessionIdMatches(markerMatches.map(({ sessionKey: mappedKey, entry }) => [mappedKey, entry]), marker.sessionId) ?? (markerMatches.length === 0 ? params.sessionKey : undefined))
                : params.sessionKey;
        if (!sessionKey || !storePath) {
            return [];
        }
        const entries = (await loadTranscriptEvents({
            agentId,
            sessionId,
            sessionKey,
            storePath,
        }));
        migrateSessionEntries(entries);
        const sessionEntries = entries.filter((entry) => entry.type !== "session");
        const tree = scanSessionTranscriptTree(sessionEntries);
        if (!tree.hasLeafUpdate) {
            return buildSessionContext(sessionEntries).messages;
        }
        const hasSnapshotLeaf = params.snapshotLeafId !== undefined;
        let branchEntries = hasSnapshotLeaf
            ? buildSessionBranchEntries(tree, params.snapshotLeafId)
            : undefined;
        if (hasSnapshotLeaf && branchEntries === undefined) {
            diag.debug(`btw snapshot leaf unavailable: sessionId=${sessionId} leaf=${params.snapshotLeafId}`);
        }
        branchEntries ??= buildSessionBranchEntries(tree, tree.leafId);
        if (!hasSnapshotLeaf && isTrailingUserMessage(branchEntries?.at(-1))) {
            // Auto-selecting the newest branch must not include the current user turn
            // that triggered BTW handoff; the subagent should continue from its parent.
            const trailingId = readSessionEntryId(branchEntries.at(-1));
            const parentId = trailingId ? tree.byId.get(trailingId)?.parentId : null;
            branchEntries = parentId ? (buildSessionBranchEntries(tree, parentId) ?? []) : [];
        }
        const sessionContext = buildSessionContext(branchEntries ?? sessionEntries);
        return Array.isArray(sessionContext.messages) ? sessionContext.messages : [];
    }
    catch {
        return [];
    }
}
