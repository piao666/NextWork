import { randomUUID } from "node:crypto";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { executeSqliteQuerySync } from "../../infra/kysely-sync.js";
import { runOpenClawAgentWriteTransaction, } from "../../state/openclaw-agent-db.js";
import { collectSessionEntryLookupKeys, readSessionEntryRow, readSessionIdentitySnapshot, writeSessionEntry, } from "./session-accessor.sqlite-entry-store.js";
import { emitCommittedSessionIdentityDiff } from "./session-accessor.sqlite-identity.js";
import { formatSqliteSessionReferenceForScope, getSessionKysely, normalizeSqliteSessionKey, resolveSqliteScope, runExclusiveSqliteSessionWrite, toDatabaseOptions, } from "./session-accessor.sqlite-scope.js";
import { appendTranscriptEventsInTransaction, readTranscriptIdentityByEventId, } from "./session-accessor.sqlite-transcript-store.js";
import { buildSessionCreationStamp } from "./session-entry-provenance.js";
import { createSessionTranscriptHeader } from "./transcript-header.js";
import { SESSION_TOTAL_TOKENS_VERSION, } from "./types.js";
export async function branchCompactionCheckpointSession(params) {
    return await applySqliteCompactionCheckpointSessionOperation({ ...params, kind: "branch" });
}
export async function restoreCompactionCheckpointSession(params) {
    return await applySqliteCompactionCheckpointSessionOperation({ ...params, kind: "restore" });
}
async function applySqliteCompactionCheckpointSessionOperation(operation) {
    const sourceKey = normalizeSqliteSessionKey(operation.kind === "branch"
        ? (operation.sourceStoreKey ?? operation.sourceKey)
        : (operation.sessionStoreKey ?? operation.sessionKey));
    const targetKey = normalizeSqliteSessionKey(operation.kind === "branch" ? operation.nextKey : operation.sessionKey);
    const resolved = resolveSqliteScope({
        ...(operation.agentId ? { agentId: operation.agentId } : {}),
        ...(operation.env ? { env: operation.env } : {}),
        sessionKey: sourceKey,
        ...(operation.storePath ? { storePath: operation.storePath } : {}),
    });
    return await runExclusiveSqliteSessionWrite(resolved, async () => {
        const committed = runOpenClawAgentWriteTransaction((database) => {
            const identityKeys = uniqueStrings([
                ...collectSessionEntryLookupKeys(database, sourceKey),
                ...collectSessionEntryLookupKeys(database, targetKey),
            ]);
            const previousIdentity = readSessionIdentitySnapshot(database, identityKeys);
            const result = applySqliteCompactionCheckpointSessionOperationInTransaction(database, resolved, operation, sourceKey, targetKey);
            return {
                previousIdentity,
                currentIdentity: readSessionIdentitySnapshot(database, identityKeys),
                result,
            };
        }, toDatabaseOptions(resolved));
        emitCommittedSessionIdentityDiff(committed.previousIdentity, committed.currentIdentity);
        return committed.result;
    });
}
function applySqliteCompactionCheckpointSessionOperationInTransaction(database, resolved, operation, sourceKey, targetKey) {
    const currentEntry = readSessionEntryRow(database, sourceKey)?.entry;
    if (!currentEntry?.sessionId) {
        return { status: "missing-session" };
    }
    if (currentEntry.sessionId !== operation.expectedState.sessionId ||
        currentEntry.lifecycleRevision !== operation.expectedState.lifecycleRevision) {
        return { status: "conflict" };
    }
    if (currentEntry.modelSelectionLocked === true) {
        return { status: "model-selection-locked" };
    }
    const checkpoint = readSessionCompactionCheckpoint(currentEntry, operation.checkpointId);
    if (!checkpoint) {
        return { status: "missing-checkpoint" };
    }
    const forked = forkSqliteCheckpointTranscriptInTransaction(database, resolved, {
        checkpoint,
        legacySource: operation.legacySource,
        targetSessionKey: targetKey,
    });
    if (forked.status !== "created") {
        return forked;
    }
    const nextEntry = operation.kind === "branch"
        ? cloneSqliteCheckpointSessionEntry({
            currentEntry,
            creation: operation.creation,
            label: currentEntry.label?.trim()
                ? `${currentEntry.label.trim()} (checkpoint)`
                : "Checkpoint branch",
            nextSessionId: forked.sessionId,
            parentSessionKey: normalizeSqliteSessionKey(operation.sourceKey),
            totalTokens: forked.totalTokens,
        })
        : cloneSqliteCheckpointSessionEntry({
            currentEntry,
            nextSessionId: forked.sessionId,
            preserveCompactionCheckpoints: true,
            totalTokens: forked.totalTokens,
        });
    writeSessionEntry(database, targetKey, nextEntry);
    return {
        status: "created",
        key: targetKey,
        checkpoint,
        entry: nextEntry,
    };
}
function forkSqliteCheckpointTranscriptInTransaction(database, resolved, params) {
    const sources = resolveSqliteCheckpointTranscriptForkSources(params.checkpoint);
    if (sources.length === 0) {
        return { status: "missing-boundary" };
    }
    let lastFailure = {
        status: "missing-boundary",
    };
    let selected;
    for (const source of sources) {
        const rows = readSqliteTranscriptRowsForFork(database, source);
        if (rows.status === "created") {
            selected = { source, rows: rows.events };
            break;
        }
        lastFailure = rows;
    }
    const legacySource = selected
        ? undefined
        : resolvePreparedLegacyCheckpointSource(params.checkpoint, params.legacySource);
    if (!selected && !legacySource) {
        return lastFailure;
    }
    const sessionId = randomUUID();
    const targetScope = {
        ...resolved,
        sessionId,
        sessionKey: params.targetSessionKey,
    };
    const sessionFile = formatSqliteSessionReferenceForScope(targetScope);
    const selectedEvents = selected?.rows ?? legacySource?.events ?? [];
    const totalTokens = selected?.source.totalTokens ?? legacySource?.totalTokens;
    appendTranscriptEventsInTransaction(database, targetScope, [
        createSessionTranscriptHeader({
            cwd: readTranscriptHeaderCwd(selectedEvents),
            sessionId,
        }),
        ...selectedEvents.filter((event) => !isSessionTranscriptHeader(event)),
    ]);
    return {
        status: "created",
        sessionId,
        sessionFile,
        ...(typeof totalTokens === "number" ? { totalTokens } : {}),
    };
}
function resolvePreparedLegacyCheckpointSource(checkpoint, source) {
    if (!source || source.checkpointId !== checkpoint.checkpointId || source.events.length === 0) {
        return undefined;
    }
    const matches = [checkpoint.preCompaction, checkpoint.postCompaction].some((position) => {
        const sessionFile = position.sessionFile?.trim();
        const sourceLeafId = position.entryId?.trim() || position.leafId?.trim() || undefined;
        return sessionFile === source.sessionFile && sourceLeafId === source.sourceLeafId;
    });
    return matches ? source : undefined;
}
function resolveSqliteCheckpointTranscriptForkSources(checkpoint) {
    const sources = [];
    const checkpointTokensTrusted = checkpoint.tokensVersion === SESSION_TOTAL_TOKENS_VERSION;
    if (checkpoint.preCompaction.sessionId) {
        const preLeafId = checkpoint.preCompaction.entryId ?? checkpoint.preCompaction.leafId;
        sources.push({
            sessionId: checkpoint.preCompaction.sessionId,
            ...(preLeafId ? { leafId: preLeafId } : {}),
            ...(checkpointTokensTrusted && typeof checkpoint.tokensBefore === "number"
                ? { totalTokens: checkpoint.tokensBefore }
                : {}),
        });
    }
    const postLeafId = checkpoint.postCompaction.entryId ?? checkpoint.postCompaction.leafId;
    if (checkpoint.postCompaction.sessionId && postLeafId) {
        sources.push({
            sessionId: checkpoint.postCompaction.sessionId,
            leafId: postLeafId,
            ...(checkpointTokensTrusted && typeof checkpoint.tokensAfter === "number"
                ? { totalTokens: checkpoint.tokensAfter }
                : {}),
        });
    }
    return sources;
}
function readSqliteTranscriptRowsForFork(database, source) {
    const boundarySeq = source.leafId
        ? readTranscriptIdentityByEventId(database, source.sessionId, source.leafId)?.seq
        : undefined;
    if (source.leafId && boundarySeq === undefined) {
        return { status: "missing-boundary" };
    }
    const db = getSessionKysely(database.db);
    const query = db
        .selectFrom("transcript_events")
        .select(["event_json", "seq"])
        .where("session_id", "=", source.sessionId)
        .orderBy("seq", "asc");
    const rows = executeSqliteQuerySync(database.db, boundarySeq === undefined ? query : query.where("seq", "<=", boundarySeq)).rows;
    if (rows.length === 0) {
        return { status: "failed" };
    }
    try {
        return {
            status: "created",
            events: rows.map((row) => JSON.parse(row.event_json)),
        };
    }
    catch {
        return { status: "failed" };
    }
}
function readSessionCompactionCheckpoint(entry, checkpointId) {
    const normalizedCheckpointId = checkpointId.trim();
    if (!normalizedCheckpointId || !Array.isArray(entry.compactionCheckpoints)) {
        return undefined;
    }
    return entry.compactionCheckpoints.find((checkpoint) => checkpoint.checkpointId === normalizedCheckpointId);
}
function cloneSqliteCheckpointSessionEntry(params) {
    const hasTotalTokens = typeof params.totalTokens === "number" && Number.isFinite(params.totalTokens);
    return {
        ...params.currentEntry,
        // A new branch belongs to its requester, including an explicitly absent
        // sandbox floor. Restore and actorless branches retain the source stamp.
        ...(params.creation
            ? {
                ...buildSessionCreationStamp(params.creation),
                createdActor: params.creation.actor,
                sandbox: params.creation.sandbox,
            }
            : {}),
        sessionId: params.nextSessionId,
        updatedAt: Date.now(),
        systemSent: false,
        abortedLastRun: false,
        lifecycleRunId: undefined,
        lastRunId: undefined,
        startedAt: undefined,
        endedAt: undefined,
        runtimeMs: undefined,
        status: undefined,
        inputTokens: undefined,
        outputTokens: undefined,
        cacheRead: undefined,
        cacheWrite: undefined,
        estimatedCostUsd: undefined,
        totalTokens: hasTotalTokens ? params.totalTokens : undefined,
        totalTokensFresh: hasTotalTokens ? true : undefined,
        totalTokensVersion: hasTotalTokens ? SESSION_TOTAL_TOKENS_VERSION : undefined,
        label: params.label ?? params.currentEntry.label,
        parentSessionKey: params.parentSessionKey ?? params.currentEntry.parentSessionKey,
        compactionCheckpoints: params.preserveCompactionCheckpoints
            ? params.currentEntry.compactionCheckpoints
            : undefined,
    };
}
function readTranscriptHeaderCwd(events) {
    const header = events.find(isSessionTranscriptHeader);
    return typeof header?.cwd === "string" && header.cwd.trim() ? header.cwd : undefined;
}
function isSessionTranscriptHeader(event) {
    return Boolean(event &&
        typeof event === "object" &&
        !Array.isArray(event) &&
        event.type === "session");
}
