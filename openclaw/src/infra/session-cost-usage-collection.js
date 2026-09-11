import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { materializeSessionArchiveForRead, SESSION_ARCHIVE_ZSTD_SUFFIX, } from "../config/sessions/archive-compression.js";
import { isSessionArchiveArtifactName, isUsageCountedSessionTranscriptFileName, parseSessionArchiveTimestamp, parseUsageCountedSessionIdFromFileName, } from "../config/sessions/artifacts.js";
import { formatSqliteSessionFileMarker, parseSqliteSessionFileMarker, } from "../config/sessions/legacy-sqlite-marker.js";
import { resolveDefaultSessionStorePath, resolveSessionFilePathCore, resolveSessionTranscriptsDirForAgent, } from "../config/sessions/paths.js";
import { listSessionTranscriptInstances, loadSessionEntry, loadTranscriptEventsSync, readTranscriptStatsSync, } from "../config/sessions/session-accessor.js";
import { resolveSqliteTargetFromSessionStorePath } from "../config/sessions/session-sqlite-target.js";
import { streamSessionTranscriptLines } from "../config/sessions/transcript-stream.js";
import { selectVisibleTranscriptEvents } from "../config/sessions/transcript-visible-events.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { resolveOpenClawAgentSqlitePath } from "../state/openclaw-agent-db.js";
import { runTasksWithConcurrency } from "../utils/run-with-concurrency.js";
export const USAGE_COST_TRANSCRIPT_STAT_CONCURRENCY = 32;
function resolveUsageCostSessionStorePath(params) {
    return params.sessionsDir
        ? path.join(params.sessionsDir, "sessions.json")
        : resolveDefaultSessionStorePath(params.agentId);
}
async function listUsageCountedTranscriptFileStats(agentId, params) {
    const sessionsDir = params?.sessionsDir ?? resolveSessionTranscriptsDirForAgent(agentId);
    let entries;
    try {
        entries = await fs.promises.readdir(sessionsDir, { withFileTypes: true });
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return [];
        }
        throw error;
    }
    const tasks = entries
        .filter((entry) => entry.isFile() && isUsageCountedSessionTranscriptFileName(entry.name))
        .map((entry) => async () => {
        const filePath = path.join(sessionsDir, entry.name);
        let stats;
        try {
            stats = await fs.promises.stat(filePath);
        }
        catch (error) {
            if (error.code === "ENOENT") {
                return undefined;
            }
            throw error;
        }
        if (params?.minMtimeMs !== undefined && stats.mtimeMs < params.minMtimeMs) {
            return undefined;
        }
        // Compressed archives normalize to their materialized plain-JSONL cache
        // at discovery, so every downstream size, incremental offset, and cache
        // signature measures decompressed bytes; mixing offset spaces would
        // truncate or overcount archived usage.
        if (filePath.endsWith(SESSION_ARCHIVE_ZSTD_SUFFIX)) {
            try {
                const materialized = materializeSessionArchiveForRead(filePath);
                const materializedStats = await fs.promises.stat(materialized);
                return {
                    filePath: materialized,
                    kind: "jsonl",
                    size: materializedStats.size,
                    mtimeMs: stats.mtimeMs,
                    device: materializedStats.dev,
                    inode: materializedStats.ino,
                };
            }
            catch (error) {
                if (error.code === "ENOENT") {
                    return undefined;
                }
                throw error;
            }
        }
        return {
            filePath,
            kind: "jsonl",
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            device: stats.dev,
            inode: stats.ino,
        };
    });
    const { firstError, hasError, results } = await runTasksWithConcurrency({
        tasks,
        limit: USAGE_COST_TRANSCRIPT_STAT_CONCURRENCY,
    });
    if (hasError) {
        throw firstError;
    }
    return results.filter((file) => Boolean(file));
}
function listUsageCountedSqliteTranscriptStats(agentId, params) {
    const storePath = resolveUsageCostSessionStorePath({
        agentId,
        ...(params?.sessionsDir ? { sessionsDir: params.sessionsDir } : {}),
    });
    const files = [];
    // This scan reads transcript identity/timestamps only; clone:false avoids
    // cloning every current entry before the history projection and SQL rollups.
    for (const instance of listSessionTranscriptInstances({ agentId, storePath, clone: false })) {
        const marker = { agentId, sessionId: instance.sessionId, storePath };
        const mtimeMs = instance.updatedAtMs;
        if (params?.minMtimeMs !== undefined && mtimeMs < params.minMtimeMs) {
            continue;
        }
        // Usage scans run across every session on hot paths; byte sizes come from
        // a SQL aggregate so no transcript row is materialized (#86718 class).
        const stats = readTranscriptStatsSync({
            agentId: marker.agentId,
            sessionId: marker.sessionId,
            storePath: marker.storePath,
        });
        files.push({
            filePath: formatCanonicalUsageCostSqliteMarker(marker),
            kind: "sqlite",
            mtimeMs,
            sessionId: marker.sessionId,
            size: stats.sizeBytes,
            eventCount: stats.eventCount,
            maxSeq: stats.maxSeq,
        });
    }
    return files;
}
function formatCanonicalUsageCostSqliteMarker(marker) {
    const storePath = resolveSqliteTargetFromSessionStorePath(marker.storePath, { agentId: marker.agentId }).path ??
        resolveOpenClawAgentSqlitePath({ agentId: marker.agentId });
    return formatSqliteSessionFileMarker({ ...marker, storePath });
}
export async function listUsageCountedTranscriptStats(agentId, params) {
    const fileBacked = await listUsageCountedTranscriptFileStats(agentId, params);
    const sqliteBacked = listUsageCountedSqliteTranscriptStats(agentId, params);
    const sqliteSessionIds = new Set(sqliteBacked.map((file) => file.sessionId).filter(Boolean));
    const canonicalFileBacked = fileBacked.filter((file) => {
        const sessionId = parseUsageCountedSessionIdFromFileName(path.basename(file.filePath));
        return !sessionId || !sqliteSessionIds.has(sessionId);
    });
    return [...canonicalFileBacked, ...sqliteBacked];
}
export async function resolveUsageCostTranscriptFile(sessionFile) {
    const marker = parseSqliteSessionFileMarker(sessionFile);
    if (marker) {
        const stats = readTranscriptStatsSync({
            agentId: marker.agentId,
            sessionId: marker.sessionId,
            storePath: marker.storePath,
        });
        return {
            filePath: formatCanonicalUsageCostSqliteMarker(marker),
            kind: "sqlite",
            mtimeMs: stats.lastMutationAtMs ?? 0,
            sessionId: marker.sessionId,
            size: stats.sizeBytes,
            eventCount: stats.eventCount,
            maxSeq: stats.maxSeq,
        };
    }
    if (sessionFile.endsWith(SESSION_ARCHIVE_ZSTD_SUFFIX)) {
        try {
            const archiveStats = await fs.promises.stat(sessionFile);
            const materialized = materializeSessionArchiveForRead(sessionFile);
            const materializedStats = await fs.promises.stat(materialized);
            return {
                filePath: materialized,
                kind: "jsonl",
                size: materializedStats.size,
                mtimeMs: archiveStats.mtimeMs,
                device: materializedStats.dev,
                inode: materializedStats.ino,
            };
        }
        catch {
            return undefined;
        }
    }
    const stats = await fs.promises.stat(sessionFile).catch(() => null);
    return stats
        ? {
            filePath: sessionFile,
            kind: "jsonl",
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            device: stats.dev,
            inode: stats.ino,
        }
        : undefined;
}
function loadSqliteUsageTranscriptEvents(marker) {
    return selectVisibleTranscriptEvents(loadTranscriptEventsSync({
        agentId: marker.agentId,
        sessionId: marker.sessionId,
        storePath: marker.storePath,
    })).filter(isRecord);
}
export async function* readTranscriptRecords(filePath) {
    const marker = parseSqliteSessionFileMarker(filePath);
    if (marker) {
        for (const event of loadSqliteUsageTranscriptEvents(marker)) {
            yield event;
        }
        return;
    }
    // Durable byte-offset scans own their checkpoint reader. Diagnostic history
    // shares the canonical transcript stream and materializes archive bytes once.
    const transcriptPath = filePath.endsWith(SESSION_ARCHIVE_ZSTD_SUFFIX)
        ? materializeSessionArchiveForRead(filePath)
        : filePath;
    for await (const line of streamSessionTranscriptLines(transcriptPath)) {
        try {
            const parsed = JSON.parse(line);
            if (isRecord(parsed)) {
                yield parsed;
            }
        }
        catch {
            // Historical transcripts can contain malformed records.
        }
    }
}
export async function* readTranscriptRecordsBestEffort(filePath) {
    try {
        yield* readTranscriptRecords(filePath);
    }
    catch {
        // Diagnostic readers return the records available before a stream failure.
        // Durable cache scans use the strict reader so partial data is never marked fresh.
    }
}
export function resolveExistingUsageSessionFile(params) {
    const sessionId = normalizeOptionalString(params.sessionId);
    const target = params.sessionTarget
        ? {
            agentId: normalizeOptionalString(params.sessionTarget.agentId),
            sessionId: normalizeOptionalString(params.sessionTarget.sessionId),
            sessionKey: normalizeOptionalString(params.sessionTarget.sessionKey),
            storePath: normalizeOptionalString(params.sessionTarget.storePath),
        }
        : undefined;
    const completeTarget = Boolean(target?.agentId && target.sessionId && target.sessionKey && target.storePath);
    if (target && completeTarget) {
        const targetKeyAgentId = parseAgentSessionKey(target.sessionKey)?.agentId;
        const targetKeyEntry = loadSessionEntry({
            agentId: target.agentId,
            sessionKey: target.sessionKey,
            storePath: target.storePath,
        });
        // Complete targets remain authoritative after metadata cleanup; reject
        // only an existing key row that proves the identity is stale.
        if ((sessionId !== undefined && target.sessionId !== sessionId) ||
            target.agentId !== params.agentId ||
            (targetKeyAgentId && targetKeyAgentId !== target.agentId) ||
            (targetKeyEntry && targetKeyEntry.sessionId !== target.sessionId)) {
            return undefined;
        }
        return formatCanonicalUsageCostSqliteMarker({
            agentId: target.agentId,
            sessionId: target.sessionId,
            storePath: target.storePath,
        });
    }
    const legacySessionFile = params.sessionEntry
        ?.sessionFile;
    const entryMarker = parseSqliteSessionFileMarker(typeof legacySessionFile === "string" ? legacySessionFile : undefined);
    const explicitMarker = parseSqliteSessionFileMarker(params.sessionFile);
    const matchingEntryMarker = entryMarker &&
        entryMarker.agentId === params.agentId &&
        (!sessionId || entryMarker.sessionId === sessionId)
        ? entryMarker
        : undefined;
    const matchingExplicitMarker = explicitMarker &&
        explicitMarker.agentId === params.agentId &&
        (!sessionId || explicitMarker.sessionId === sessionId)
        ? explicitMarker
        : undefined;
    if (!matchingEntryMarker && explicitMarker && !matchingExplicitMarker) {
        return undefined;
    }
    const sqliteMarker = matchingEntryMarker ?? matchingExplicitMarker;
    const targetKeyAgentId = parseAgentSessionKey(target?.sessionKey)?.agentId;
    const targetKeyEntry = target?.sessionKey && sqliteMarker && !completeTarget
        ? loadSessionEntry({
            agentId: sqliteMarker.agentId,
            sessionKey: target.sessionKey,
            storePath: sqliteMarker.storePath,
        })
        : undefined;
    if (target &&
        !completeTarget &&
        sqliteMarker &&
        ((target.agentId && target.agentId !== sqliteMarker.agentId) ||
            (target.sessionId && target.sessionId !== sqliteMarker.sessionId) ||
            (targetKeyAgentId && targetKeyAgentId !== sqliteMarker.agentId) ||
            (target.sessionKey && targetKeyEntry?.sessionId !== sqliteMarker.sessionId) ||
            (target.storePath && path.resolve(target.storePath) !== path.resolve(sqliteMarker.storePath)))) {
        return undefined;
    }
    if (sqliteMarker) {
        return formatSqliteSessionFileMarker(sqliteMarker);
    }
    // An explicit JSONL artifact remains a supported read boundary, but a stale
    // entry marker alone must not redirect the requested session.
    if (entryMarker && !params.sessionFile) {
        return undefined;
    }
    const candidate = params.sessionFile ??
        (sessionId
            ? resolveSessionFilePathCore(sessionId, params.sessionEntry, {
                agentId: params.agentId,
            })
            : undefined);
    if (candidate && fs.existsSync(candidate)) {
        return candidate;
    }
    if (!sessionId) {
        return candidate;
    }
    try {
        const sessionsDir = candidate
            ? path.dirname(candidate)
            : resolveSessionTranscriptsDirForAgent(params.agentId);
        const baseFileName = `${sessionId}.jsonl`;
        const entries = fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((entry) => {
            return (entry.isFile() &&
                (entry.name === baseFileName ||
                    entry.name.startsWith(`${baseFileName}.reset.`) ||
                    entry.name.startsWith(`${baseFileName}.deleted.`)));
        });
        const primary = entries.find((entry) => entry.name === baseFileName);
        if (primary) {
            return path.join(sessionsDir, primary.name);
        }
        const latestArchive = entries
            .filter((entry) => isSessionArchiveArtifactName(entry.name))
            .map((entry) => entry.name)
            .toSorted((a, b) => {
            const tsA = parseSessionArchiveTimestamp(a, "deleted") ??
                parseSessionArchiveTimestamp(a, "reset") ??
                0;
            const tsB = parseSessionArchiveTimestamp(b, "deleted") ??
                parseSessionArchiveTimestamp(b, "reset") ??
                0;
            return tsB - tsA || b.localeCompare(a);
        })[0];
        return latestArchive ? path.join(sessionsDir, latestArchive) : candidate;
    }
    catch {
        return candidate;
    }
}
