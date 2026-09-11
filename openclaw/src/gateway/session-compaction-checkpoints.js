// Gateway session compaction checkpoint manager.
// Captures, trims, forks, and cleans transcript checkpoints around compaction.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { migrateSessionEntries, } from "../agents/sessions/session-manager.js";
import { SESSION_TOTAL_TOKENS_VERSION, } from "../config/sessions.js";
import { isCompactionCheckpointTranscriptFileName } from "../config/sessions/artifacts.js";
import { readFileRangeAsync } from "../config/sessions/file-range.js";
import { parseSqliteSessionFileMarker } from "../config/sessions/legacy-sqlite-marker.js";
import { loadSessionEntry, loadTranscriptEventsSync, patchSessionEntryCore, } from "../config/sessions/session-accessor.js";
import { branchCompactionCheckpointSession, restoreCompactionCheckpointSession, } from "../config/sessions/session-accessor.sqlite-checkpoint.js";
import { streamSessionTranscriptLines } from "../config/sessions/transcript-stream.js";
import { scanSessionTranscriptTree } from "../config/sessions/transcript-tree.js";
import { captureOwnedTranscriptWriteAssertion } from "../config/sessions/transcript-write-context.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveGatewaySessionStoreTarget } from "./session-utils.js";
const log = createSubsystemLogger("gateway/session-compaction-checkpoints");
const MAX_COMPACTION_CHECKPOINTS_PER_SESSION = 25;
const MAX_COMPACTION_CHECKPOINT_LEAF_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_COMPACTION_CHECKPOINT_RETAINED_BYTES_PER_SESSION = 128 * 1024 * 1024;
export function resolveCompactionCheckpointTranscriptPosition(params) {
    const leafId = params.preferredLeafId ?? params.transcriptState?.leafId ?? undefined;
    const entryId = params.transcriptState?.entryId ?? leafId;
    return {
        ...(leafId ? { leafId } : {}),
        ...(entryId ? { entryId } : {}),
    };
}
function checkpointSnapshotPath(checkpoint) {
    return checkpoint.preCompaction.sessionFile?.trim() || undefined;
}
function checkpointSnapshotBytes(checkpoint, snapshotBytesByPath) {
    const sessionFile = checkpointSnapshotPath(checkpoint);
    if (!sessionFile) {
        return 0;
    }
    const bytes = snapshotBytesByPath.get(sessionFile);
    return typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}
function trimSessionCheckpoints(checkpoints, snapshotBytesByPath = new Map()) {
    if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
        return { kept: undefined, removed: [] };
    }
    const countTrimmed = checkpoints.slice(-MAX_COMPACTION_CHECKPOINTS_PER_SESSION);
    const countRemoved = checkpoints.slice(0, Math.max(0, checkpoints.length - countTrimmed.length));
    const keptNewestFirst = [];
    const byteRemovedNewestFirst = [];
    let retainedBytes = 0;
    for (let index = countTrimmed.length - 1; index >= 0; index -= 1) {
        const checkpoint = countTrimmed[index];
        if (!checkpoint) {
            continue;
        }
        const checkpointBytes = checkpointSnapshotBytes(checkpoint, snapshotBytesByPath);
        const keepNewestCheckpoint = keptNewestFirst.length === 0;
        if (keepNewestCheckpoint ||
            retainedBytes + checkpointBytes <= MAX_COMPACTION_CHECKPOINT_RETAINED_BYTES_PER_SESSION) {
            keptNewestFirst.push(checkpoint);
            retainedBytes += checkpointBytes;
        }
        else {
            byteRemovedNewestFirst.push(checkpoint);
        }
    }
    const kept = keptNewestFirst.toReversed();
    return {
        kept: kept.length > 0 ? kept : undefined,
        removed: [...countRemoved, ...byteRemovedNewestFirst.toReversed()],
    };
}
function sessionStoreCheckpoints(entry) {
    return Array.isArray(entry?.compactionCheckpoints) ? [...entry.compactionCheckpoints] : [];
}
async function statCheckpointSnapshotBytes(checkpoints) {
    const bytesByPath = new Map();
    await Promise.all(checkpoints.map(async (checkpoint) => {
        const sessionFile = checkpointSnapshotPath(checkpoint);
        if (!sessionFile || bytesByPath.has(sessionFile)) {
            return;
        }
        try {
            const stat = await fs.stat(sessionFile);
            bytesByPath.set(sessionFile, stat.isFile() ? stat.size : 0);
        }
        catch {
            bytesByPath.set(sessionFile, 0);
        }
    }));
    return bytesByPath;
}
/** Resolve the stored checkpoint reason from compaction trigger state. */
export function resolveSessionCompactionCheckpointReason(params) {
    if (params.trigger === "manual") {
        return "manual";
    }
    if (params.timedOut) {
        return "timeout-retry";
    }
    if (params.trigger === "overflow") {
        return "overflow-retry";
    }
    return "auto-threshold";
}
const SESSION_HEADER_READ_MAX_BYTES = 64 * 1024;
const SESSION_TAIL_READ_INITIAL_BYTES = 64 * 1024;
async function readSessionHeaderFromTranscriptAsync(sessionFile) {
    let fileHandle;
    try {
        fileHandle = await fs.open(sessionFile, "r");
        const buffer = await readFileRangeAsync(fileHandle, 0, SESSION_HEADER_READ_MAX_BYTES);
        if (buffer.length <= 0) {
            return null;
        }
        const chunk = buffer.toString("utf-8");
        const firstLine = chunk
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0);
        if (!firstLine) {
            return null;
        }
        const parsed = JSON.parse(firstLine);
        if (parsed.type !== "session" || typeof parsed.id !== "string" || !parsed.id.trim()) {
            return null;
        }
        return {
            id: parsed.id.trim(),
            ...(typeof parsed.cwd === "string" && parsed.cwd.trim() ? { cwd: parsed.cwd } : {}),
        };
    }
    catch {
        return null;
    }
    finally {
        if (fileHandle) {
            await fileHandle.close().catch(() => undefined);
        }
    }
}
async function readSessionIdFromTranscriptHeaderAsync(sessionFile) {
    return (await readSessionHeaderFromTranscriptAsync(sessionFile))?.id ?? null;
}
function parseTranscriptLine(line) {
    try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return null;
        }
        return parsed;
    }
    catch {
        return null;
    }
}
async function readTranscriptEntriesForForkAsync(params) {
    const entries = [];
    const stopAfterEntryId = params.stopAfterEntryId?.trim();
    let foundStopEntry = false;
    try {
        for await (const line of streamSessionTranscriptLines(params.sessionFile)) {
            try {
                const parsed = JSON.parse(line);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    continue;
                }
                entries.push(parsed);
                if (stopAfterEntryId &&
                    parsed.type !== "session" &&
                    parsed.id === stopAfterEntryId) {
                    foundStopEntry = true;
                    break;
                }
            }
            catch {
                // Match session runtime's loader: malformed JSONL entries are ignored.
            }
        }
    }
    catch {
        return null;
    }
    const firstEntry = entries[0];
    if (firstEntry?.type !== "session" || typeof firstEntry.id !== "string") {
        return null;
    }
    if (stopAfterEntryId && !foundStopEntry) {
        return null;
    }
    return entries;
}
function trimTranscriptEntriesThroughLeaf(entries, leafId) {
    const normalizedLeafId = leafId?.trim();
    if (!normalizedLeafId) {
        return entries;
    }
    const leafIndex = entries.findIndex((entry, index) => index > 0 && entry.id === normalizedLeafId);
    if (leafIndex < 1) {
        return null;
    }
    return entries.slice(0, leafIndex + 1);
}
export async function readSessionLeafStateFromTranscriptAsync(sessionFile, maxBytes = MAX_COMPACTION_CHECKPOINT_LEAF_SCAN_BYTES) {
    if (typeof sessionFile !== "string") {
        const records = loadTranscriptEventsSync(sessionFile).filter((event) => Boolean(event) && typeof event === "object" && !Array.isArray(event));
        return readSessionLeafStateFromRecords(records);
    }
    const sqliteMarker = parseSqliteSessionFileMarker(sessionFile);
    if (sqliteMarker) {
        const records = loadTranscriptEventsSync(sqliteMarker).filter((event) => Boolean(event) && typeof event === "object" && !Array.isArray(event));
        return readSessionLeafStateFromRecords(records);
    }
    let fileHandle;
    try {
        fileHandle = await fs.open(sessionFile, "r");
        const stat = await fileHandle.stat();
        if (!stat.isFile() || stat.size <= 0) {
            return null;
        }
        const requestedMaxBytes = Number.isFinite(maxBytes)
            ? Math.max(1024, Math.floor(maxBytes))
            : MAX_COMPACTION_CHECKPOINT_LEAF_SCAN_BYTES;
        const maxReadableBytes = Math.min(stat.size, requestedMaxBytes);
        let readLength = Math.min(maxReadableBytes, SESSION_TAIL_READ_INITIAL_BYTES);
        while (readLength > 0) {
            const readStart = Math.max(0, stat.size - readLength);
            const buffer = await readFileRangeAsync(fileHandle, readStart, readLength);
            const lines = buffer.toString("utf-8").split(/\r?\n/);
            // If we did not read from the beginning, the first line may be a suffix of
            // a larger JSONL entry. Ignore it and grow the window if no complete entry
            // is found.
            const candidateLines = readStart > 0 ? lines.slice(1) : lines;
            const records = [];
            let latestEntryId;
            for (const candidateLine of candidateLines) {
                const line = candidateLine.trim();
                if (!line) {
                    continue;
                }
                const parsed = parseTranscriptLine(line);
                if (!parsed) {
                    continue;
                }
                records.push(parsed);
                if (parsed.type === "session") {
                    continue;
                }
                const entryId = typeof parsed.id === "string" ? parsed.id.trim() : "";
                if (entryId) {
                    latestEntryId = entryId;
                }
            }
            const tree = scanSessionTranscriptTree(records);
            if (latestEntryId && tree.hasLeafUpdate && (!tree.hasInvalidLeafControl || readStart === 0)) {
                return { entryId: latestEntryId, leafId: tree.leafId };
            }
            if (readStart === 0) {
                return null;
            }
            const nextReadLength = Math.min(maxReadableBytes, readLength * 2);
            if (nextReadLength === readLength) {
                // The selected leaf can precede the bounded window on very large
                // transcripts. Keep a stable raw truncation point; reopening the full
                // fork will resolve its actual active branch.
                return latestEntryId ? { entryId: latestEntryId, leafId: latestEntryId } : null;
            }
            readLength = nextReadLength;
        }
    }
    catch {
        return null;
    }
    finally {
        if (fileHandle) {
            await fileHandle.close().catch(() => undefined);
        }
    }
    return null;
}
function readSessionLeafStateFromRecords(records) {
    let latestEntryId;
    for (const record of records) {
        if (record.type === "session") {
            continue;
        }
        const entryId = typeof record.id === "string" ? record.id.trim() : "";
        if (entryId) {
            latestEntryId = entryId;
        }
    }
    if (!latestEntryId) {
        return null;
    }
    const tree = scanSessionTranscriptTree(records);
    return { entryId: latestEntryId, leafId: tree.leafId };
}
function resolveCheckpointTranscriptForkSource(checkpoint) {
    const checkpointTokensTrusted = checkpoint.tokensVersion === SESSION_TOTAL_TOKENS_VERSION;
    const preCompactionFile = checkpoint.preCompaction.sessionFile?.trim();
    if (preCompactionFile) {
        return {
            sourceFile: preCompactionFile,
            sourceLeafId: checkpoint.preCompaction.entryId ?? checkpoint.preCompaction.leafId,
            totalTokens: checkpointTokensTrusted ? checkpoint.tokensBefore : undefined,
        };
    }
    const postCompactionFile = checkpoint.postCompaction.sessionFile?.trim();
    if (!postCompactionFile) {
        return null;
    }
    const postCompactionLeafId = checkpoint.postCompaction.entryId ?? checkpoint.postCompaction.leafId;
    if (!postCompactionLeafId) {
        return null;
    }
    return {
        sourceFile: postCompactionFile,
        sourceLeafId: postCompactionLeafId,
        totalTokens: checkpointTokensTrusted ? checkpoint.tokensAfter : undefined,
    };
}
async function prepareLegacyCheckpointSource(checkpoint) {
    if (!checkpoint) {
        return undefined;
    }
    const forkSource = resolveCheckpointTranscriptForkSource(checkpoint);
    if (!forkSource) {
        return undefined;
    }
    const entries = await readTranscriptEntriesForForkAsync({
        sessionFile: forkSource.sourceFile,
        stopAfterEntryId: forkSource.sourceLeafId,
    });
    if (!entries) {
        return undefined;
    }
    migrateSessionEntries(entries);
    const events = trimTranscriptEntriesThroughLeaf(entries, forkSource.sourceLeafId);
    if (!events) {
        return undefined;
    }
    return {
        checkpointId: checkpoint.checkpointId,
        events,
        sessionFile: forkSource.sourceFile,
        ...(forkSource.sourceLeafId ? { sourceLeafId: forkSource.sourceLeafId } : {}),
        ...(typeof forkSource.totalTokens === "number" ? { totalTokens: forkSource.totalTokens } : {}),
    };
}
function findCheckpoint(entry, checkpointId) {
    return entry?.compactionCheckpoints?.find((checkpoint) => checkpoint.checkpointId === checkpointId);
}
async function branchCheckpointSessionFromStoredBoundary(params) {
    const entry = loadSessionEntry({
        ...(params.agentId ? { agentId: params.agentId } : {}),
        storePath: params.storePath,
        sessionKey: params.sourceStoreKey ?? params.sourceKey,
    });
    const legacySource = await prepareLegacyCheckpointSource(findCheckpoint(entry, params.checkpointId));
    return await branchCompactionCheckpointSession({
        ...(params.agentId ? { agentId: params.agentId } : {}),
        storePath: params.storePath,
        sourceKey: params.sourceKey,
        nextKey: params.nextKey,
        checkpointId: params.checkpointId,
        expectedState: params.expectedState,
        creation: params.creation,
        ...(params.sourceStoreKey ? { sourceStoreKey: params.sourceStoreKey } : {}),
        ...(legacySource ? { legacySource } : {}),
    });
}
async function restoreCheckpointSessionFromStoredBoundary(params) {
    const entry = loadSessionEntry({
        ...(params.agentId ? { agentId: params.agentId } : {}),
        storePath: params.storePath,
        sessionKey: params.sessionStoreKey ?? params.sessionKey,
    });
    const legacySource = await prepareLegacyCheckpointSource(findCheckpoint(entry, params.checkpointId));
    return await restoreCompactionCheckpointSession({
        ...(params.agentId ? { agentId: params.agentId } : {}),
        storePath: params.storePath,
        sessionKey: params.sessionKey,
        checkpointId: params.checkpointId,
        expectedState: params.expectedState,
        ...(params.sessionStoreKey ? { sessionStoreKey: params.sessionStoreKey } : {}),
        ...(legacySource ? { legacySource } : {}),
    });
}
/**
 * Creates the current file-backed compaction checkpoint domain store.
 *
 * The branch/restore operations own the transcript fork plus session entry
 * update so a SQLite implementation can copy transcript rows and update
 * `session_nodes.entry_json` inside one write transaction.
 */
export function createFileBackedCompactionCheckpointStore() {
    return {
        captureSnapshot: captureCompactionCheckpointSnapshotAsync,
        persistCheckpoint: persistSessionCompactionCheckpoint,
        cleanupSnapshot: cleanupCompactionCheckpointSnapshot,
        branchCheckpointSession: branchCheckpointSessionFromStoredBoundary,
        restoreCheckpointSession: restoreCheckpointSessionFromStoredBoundary,
    };
}
/**
 * Capture the stable pre-compaction identity without duplicating the transcript.
 * Branch/restore uses the compacted successor transcript, while legacy
 * checkpoints that already have a snapshot file keep working.
 */
async function captureCompactionCheckpointSnapshotAsync(params) {
    const getLeafId = params.sessionManager && typeof params.sessionManager.getLeafId === "function"
        ? params.sessionManager.getLeafId.bind(params.sessionManager)
        : null;
    const sessionFile = params.sessionFile.trim();
    if (!sessionFile || (params.sessionManager && !getLeafId)) {
        return null;
    }
    const liveLeafId = getLeafId ? getLeafId() : undefined;
    if (getLeafId && !liveLeafId) {
        return null;
    }
    const maxBytes = params.maxBytes ?? MAX_COMPACTION_CHECKPOINT_LEAF_SCAN_BYTES;
    const sqliteTarget = params.sessionTarget ?? parseSqliteSessionFileMarker(sessionFile);
    if (sqliteTarget) {
        if (typeof params.sessionManager?.getEntries !== "function") {
            return null;
        }
        const entryRecords = params.sessionManager.getEntries();
        const transcriptState = readSessionLeafStateFromRecords(entryRecords);
        const position = resolveCompactionCheckpointTranscriptPosition({
            preferredLeafId: liveLeafId,
            transcriptState,
        });
        const leafId = position.leafId;
        if (!leafId) {
            return null;
        }
        return {
            sessionId: typeof params.sessionManager.getSessionId === "function"
                ? params.sessionManager.getSessionId()
                : sqliteTarget.sessionId,
            leafId,
            ...(position.entryId ? { entryId: position.entryId } : {}),
        };
    }
    const sessionId = await readSessionIdFromTranscriptHeaderAsync(sessionFile);
    const transcriptState = await readSessionLeafStateFromTranscriptAsync(sessionFile, maxBytes);
    const position = resolveCompactionCheckpointTranscriptPosition({
        preferredLeafId: liveLeafId,
        transcriptState,
    });
    const leafId = position.leafId;
    if (!sessionId || !leafId) {
        return null;
    }
    return {
        sessionId,
        leafId,
        ...(position.entryId ? { entryId: position.entryId } : {}),
    };
}
async function cleanupCompactionCheckpointSnapshot(snapshot) {
    if (!snapshot?.sessionFile) {
        return;
    }
    try {
        await fs.unlink(snapshot.sessionFile);
    }
    catch {
        // Best-effort cleanup; retained snapshots are harmless and easier to debug.
    }
}
async function cleanupTrimmedCompactionCheckpointFiles(params) {
    if (params.removed.length === 0 || !params.artifactDir) {
        return;
    }
    const artifactDir = path.resolve(params.artifactDir);
    const retainedPaths = new Set((params.retained ?? [])
        .map((checkpoint) => checkpoint.preCompaction.sessionFile?.trim())
        .filter((filePath) => Boolean(filePath)));
    for (const checkpoint of params.removed) {
        const sessionFile = checkpoint.preCompaction.sessionFile?.trim();
        if (!sessionFile || retainedPaths.has(sessionFile)) {
            continue;
        }
        const resolvedSessionFile = path.resolve(sessionFile);
        if (path.dirname(resolvedSessionFile) !== artifactDir ||
            !isCompactionCheckpointTranscriptFileName(path.basename(resolvedSessionFile))) {
            continue;
        }
        try {
            await fs.unlink(resolvedSessionFile);
        }
        catch {
            // Best-effort cleanup; disk budget can still collect old checkpoint artifacts.
        }
    }
}
async function persistSessionCompactionCheckpoint(params) {
    const snapshotSessionFile = params.snapshot.sessionFile?.trim();
    const postSessionFile = params.postSessionFile?.trim();
    const snapshotSqliteMarker = parseSqliteSessionFileMarker(snapshotSessionFile);
    const postSqliteMarker = parseSqliteSessionFileMarker(postSessionFile);
    const snapshotArtifactFile = snapshotSqliteMarker ? undefined : snapshotSessionFile;
    const postArtifactFile = postSqliteMarker ? undefined : postSessionFile;
    const postSourceLeafId = params.postEntryId?.trim() || params.postLeafId?.trim();
    if (!snapshotArtifactFile && !postSourceLeafId) {
        log.warn("skipping compaction checkpoint persist: missing stable fork source", {
            sessionKey: params.sessionKey,
        });
        return null;
    }
    const target = resolveGatewaySessionStoreTarget({
        cfg: params.cfg,
        key: params.sessionKey,
        ...(params.agentId ? { agentId: params.agentId } : {}),
    });
    // Snapshot sizing may outlive this owner; revalidate its captured context inside the commit.
    const assertCommitAllowed = captureOwnedTranscriptWriteAssertion({
        agentId: target.agentId,
        sessionId: params.sessionId,
        sessionKey: target.canonicalKey,
        storePath: target.storePath,
    });
    const createdAt = params.createdAt ?? Date.now();
    const checkpoint = {
        checkpointId: randomUUID(),
        sessionKey: target.canonicalKey,
        sessionId: params.sessionId,
        createdAt,
        reason: params.reason,
        tokensVersion: SESSION_TOTAL_TOKENS_VERSION,
        ...(typeof params.tokensBefore === "number" ? { tokensBefore: params.tokensBefore } : {}),
        ...(typeof params.tokensAfter === "number" ? { tokensAfter: params.tokensAfter } : {}),
        ...(params.summary?.trim() ? { summary: params.summary.trim() } : {}),
        ...(params.firstKeptEntryId?.trim()
            ? { firstKeptEntryId: params.firstKeptEntryId.trim() }
            : {}),
        preCompaction: {
            sessionId: params.snapshot.sessionId,
            ...(snapshotArtifactFile ? { sessionFile: snapshotArtifactFile } : {}),
            leafId: params.snapshot.leafId,
            ...(params.snapshot.entryId?.trim() ? { entryId: params.snapshot.entryId.trim() } : {}),
        },
        postCompaction: {
            sessionId: params.sessionId,
            ...(postArtifactFile ? { sessionFile: postArtifactFile } : {}),
            ...(params.postLeafId?.trim() ? { leafId: params.postLeafId.trim() } : {}),
            ...(params.postEntryId?.trim() ? { entryId: params.postEntryId.trim() } : {}),
        },
    };
    let trimmedCheckpoints;
    let stored = false;
    const updatedEntry = await patchSessionEntryCore({
        agentId: target.agentId,
        storePath: target.storePath,
        sessionKey: target.canonicalKey,
    }, async (existing) => {
        if (!existing.sessionId) {
            return null;
        }
        const checkpoints = sessionStoreCheckpoints(existing);
        checkpoints.push(checkpoint);
        const snapshotBytesByPath = await statCheckpointSnapshotBytes(checkpoints);
        trimmedCheckpoints = trimSessionCheckpoints(checkpoints, snapshotBytesByPath);
        stored = true;
        return {
            updatedAt: Math.max(existing.updatedAt ?? 0, createdAt),
            compactionCheckpoints: trimmedCheckpoints.kept,
        };
    }, { assertCommitAllowed });
    if (!updatedEntry || !stored) {
        log.warn("skipping compaction checkpoint persist: session not found", {
            sessionKey: params.sessionKey,
        });
        return null;
    }
    const checkpointArtifactFile = snapshotArtifactFile || postArtifactFile || "";
    await cleanupTrimmedCompactionCheckpointFiles({
        removed: trimmedCheckpoints?.removed ?? [],
        retained: trimmedCheckpoints?.kept,
        ...(checkpointArtifactFile ? { artifactDir: path.dirname(checkpointArtifactFile) } : {}),
    });
    return checkpoint;
}
export function listSessionCompactionCheckpoints(entry) {
    return sessionStoreCheckpoints(entry).toSorted((a, b) => b.createdAt - a.createdAt);
}
export function getSessionCompactionCheckpoint(params) {
    const checkpointId = params.checkpointId.trim();
    if (!checkpointId) {
        return undefined;
    }
    return listSessionCompactionCheckpoints(params.entry).find((checkpoint) => checkpoint.checkpointId === checkpointId);
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
