// Filesystem session history readers.
// Parses transcript JSONL files for messages, previews, counts, and usage metadata.
import fs from "node:fs";
import { expectDefined } from "@openclaw/normalization-core";
import { resolveIntegerOption, resolveNonNegativeIntegerOption, } from "@openclaw/normalization-core/number-coercion";
import { materializeSessionArchiveForRead } from "../config/sessions/archive-compression.js";
import { streamSessionTranscriptLines } from "../config/sessions/transcript-stream.js";
import { readFileWindowFully } from "../infra/file-read.js";
import { jsonUtf8Bytes } from "../infra/json-utf8-bytes.js";
import { projectSessionDisplayMessage } from "./session-display-projection.js";
import { aggregateSessionTranscriptUsage, } from "./session-transcript-derived-readers.js";
import { resolveSessionTranscriptCandidates, resolveSessionTranscriptResetArchiveCandidatesAsync, } from "./session-transcript-files.fs.js";
import { assertArchiveTranscriptSource, isVisibleTranscriptRecord, readSessionTranscriptIndex, selectArchiveTranscriptEntries, } from "./session-transcript-index.fs.js";
import { projectTranscriptEntryMessage } from "./session-transcript-message.js";
import { isOversizedTranscriptLine, MAX_TRANSCRIPT_PARSE_LINE_BYTES, parseTranscriptRecord, } from "./session-transcript-record-parser.js";
const RECENT_SESSION_MESSAGES_DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
function normalizeRecentSessionReadOptions(opts) {
    const maxMessages = resolveNonNegativeIntegerOption(opts?.maxMessages, 0);
    const maxBytes = resolveIntegerOption(opts?.maxBytes, RECENT_SESSION_MESSAGES_DEFAULT_MAX_BYTES, {
        min: 1024,
    });
    const maxLines = resolveIntegerOption(opts?.maxLines, maxMessages * 20 + 20, {
        min: maxMessages,
    });
    return { maxMessages, maxBytes, maxLines };
}
async function readRecentTranscriptTailLinesAsync(filePath, opts, displaySource, sessionId) {
    const { maxBytes, maxLines } = normalizeRecentSessionReadOptions(opts);
    const handle = await fs.promises.open(filePath, "r");
    try {
        const stat = await handle.stat();
        assertArchiveTranscriptSource(filePath, stat, displaySource, sessionId);
        const readLen = Math.min(stat.size, maxBytes);
        const readStart = Math.max(0, stat.size - readLen);
        const buffer = Buffer.alloc(readLen);
        const bytesRead = await readFileWindowFully(handle, buffer, readStart);
        const finalStat = await handle.stat();
        assertArchiveTranscriptSource(filePath, finalStat, displaySource, sessionId);
        if (bytesRead <= 0) {
            return [];
        }
        return buffer
            .toString("utf-8", 0, bytesRead)
            .split(/\r?\n/)
            .slice(readStart > 0 ? 1 : 0)
            .filter((line) => line.trim().length > 0)
            .slice(-maxLines);
    }
    finally {
        await handle.close();
    }
}
function parseRecentTranscriptTailSnapshot(lines, maxMessages, index) {
    const entries = lines.flatMap((line) => {
        const entry = parseTranscriptRecord(line);
        return entry ? [entry] : [];
    });
    const selected = selectArchiveTranscriptEntries(entries, true);
    const recent = selected
        .filter((entry) => isVisibleTranscriptRecord(entry.record))
        .slice(-maxMessages);
    const firstSeq = Math.max(1, index.entries.length - recent.length + 1);
    return {
        messages: recent.flatMap((entry, offset) => {
            // Reuse indexed placement, never indexed payloads: the tail's byte/line bounds still own this read.
            const indexed = entry.id ? index.byId.get(entry.id) : undefined;
            const message = projectTranscriptEntryMessage(entry.record, indexed?.seq ?? firstSeq + offset, indexed?.transcriptPosition);
            return message ? [message] : [];
        }),
        transcriptEvents: selected.map((entry) => entry.record),
    };
}
function findExistingTranscriptPath(sessionId, storePath, sessionFile, agentId) {
    return (resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile, agentId).find((value) => fs.existsSync(value)) ?? null);
}
/** Single owner for bounded reads of live JSONL artifacts and cold reset archives. */
export class ArchivedTranscriptReader {
    scope;
    constructor(scope) {
        this.scope = scope;
    }
    async resolvePath(opts) {
        return (await this.resolveArtifact(opts))?.path ?? null;
    }
    activePath() {
        return findExistingTranscriptPath(this.scope.sessionId, this.scope.storePath, this.scope.sessionFile, this.scope.agentId);
    }
    async resolveArtifact(opts) {
        if (opts.resetArchiveOnly !== true) {
            const activePath = this.activePath();
            if (activePath) {
                return { path: activePath, source: "active" };
            }
        }
        if (opts.allowResetArchiveFallback !== true) {
            return null;
        }
        const archives = await resolveSessionTranscriptResetArchiveCandidatesAsync(this.scope.sessionId, this.scope.storePath, this.scope.sessionFile, this.scope.agentId);
        for (const archivePath of archives) {
            if (!(await fs.promises.stat(archivePath).catch(() => null))?.isFile()) {
                continue;
            }
            // A live file created during discovery wins unless SQLite already selected
            // this explicitly archive-only reader after observing no live rows.
            if (opts.resetArchiveOnly !== true) {
                const activePath = this.activePath();
                if (activePath) {
                    return { path: activePath, source: "active" };
                }
            }
            try {
                return {
                    path: materializeSessionArchiveForRead(archivePath),
                    source: "reset-archive",
                };
            }
            catch {
                continue;
            }
        }
        return null;
    }
    async read(opts) {
        if (opts.mode === "recent") {
            const snapshot = await this.readRecentWithStats(opts);
            return { messages: snapshot.messages, transcriptPath: snapshot.transcriptPath };
        }
        const artifact = await this.resolveArtifact(opts);
        if (!artifact) {
            return { messages: [] };
        }
        const index = await readSessionTranscriptIndex(artifact.path, this.scope.sessionId);
        return {
            messages: index?.entries.flatMap(indexedTranscriptEntryToMessages) ?? [],
            transcriptPath: artifact.path,
        };
    }
    async readById(messageId, opts) {
        const artifact = await this.resolveArtifact(opts);
        if (!artifact) {
            return { oversized: false, found: false };
        }
        const entry = (await readSessionTranscriptIndex(artifact.path, this.scope.sessionId))?.byId.get(messageId);
        if (!entry) {
            return { oversized: false, found: false };
        }
        // Raw-byte limits still reject placeholders; only bounded, validated image recoveries qualify.
        if (entry.byteLength > MAX_TRANSCRIPT_PARSE_LINE_BYTES &&
            (entry.recoveredImageData !== true ||
                jsonUtf8Bytes(entry.record) > MAX_TRANSCRIPT_PARSE_LINE_BYTES)) {
            return { oversized: true, found: true, seq: entry.seq };
        }
        return {
            message: indexedTranscriptEntryToMessage(entry),
            seq: entry.seq,
            oversized: false,
            found: true,
        };
    }
    async readRecentWithStats(opts) {
        const artifact = await this.resolveArtifact(opts);
        if (!artifact) {
            return { messages: [], totalMessages: 0 };
        }
        const transcriptIndex = await readSessionTranscriptIndex(artifact.path, this.scope.sessionId);
        const totalMessages = transcriptIndex?.entries.length ?? 0;
        const normalized = normalizeRecentSessionReadOptions(opts);
        const snapshot = normalized.maxMessages === 0 || !transcriptIndex
            ? { messages: [], transcriptEvents: [] }
            : await readRecentSessionSnapshotFromPathAsync(artifact.path, normalized, transcriptIndex, this.scope.sessionId);
        return {
            displaySource: transcriptIndex?.displaySource,
            messages: snapshot.messages,
            transcriptEvents: snapshot.transcriptEvents,
            totalMessages,
            transcriptPath: artifact.path,
            transcriptSource: artifact.source,
        };
    }
    async readPage(opts) {
        const artifact = await this.resolveArtifact(opts);
        if (!artifact) {
            return { messages: [], totalMessages: 0 };
        }
        const index = await readSessionTranscriptIndex(artifact.path, this.scope.sessionId);
        if (!index) {
            return { messages: [], totalMessages: 0, transcriptPath: artifact.path };
        }
        const totalMessages = index.entries.length;
        const offset = Math.min(resolveNonNegativeIntegerOption(opts.offset, 0), totalMessages);
        const endExclusive = Math.max(0, totalMessages - offset);
        const start = Math.max(0, endExclusive - resolveNonNegativeIntegerOption(opts.maxMessages, 0));
        const entries = index.entries.slice(start, endExclusive);
        return {
            displaySource: index.displaySource,
            messages: entries.flatMap(indexedTranscriptEntryToMessages),
            transcriptEvents: entries.map((entry) => entry.record),
            totalMessages,
            transcriptPath: artifact.path,
            transcriptSource: artifact.source,
        };
    }
    async readAroundId(opts) {
        const artifacts = [];
        if (opts.resetArchiveOnly !== true) {
            const activePath = this.activePath();
            if (activePath) {
                artifacts.push({ path: activePath, source: "active" });
            }
        }
        if (opts.allowResetArchiveFallback === true) {
            for (const archivePath of await resolveSessionTranscriptResetArchiveCandidatesAsync(this.scope.sessionId, this.scope.storePath, this.scope.sessionFile, this.scope.agentId)) {
                try {
                    artifacts.push({
                        path: materializeSessionArchiveForRead(archivePath),
                        source: "reset-archive",
                    });
                }
                catch {
                    // Try the next valid retained generation.
                }
            }
        }
        let activeTotalMessages = 0;
        let displaySource;
        for (const artifact of artifacts) {
            const index = await readSessionTranscriptIndex(artifact.path, this.scope.sessionId);
            if (!index) {
                continue;
            }
            displaySource ??= index.displaySource;
            if (artifact.source === "active") {
                activeTotalMessages = index.entries.length;
            }
            const anchorIndex = index.entries.findIndex((entry) => entry.id === opts.messageId);
            if (anchorIndex < 0) {
                continue;
            }
            const pageSize = Math.max(1, Math.floor(opts.maxMessages));
            const olderMessages = pageSize - Math.floor(pageSize / 2) - 1;
            const start = Math.min(Math.max(0, anchorIndex - olderMessages), Math.max(0, index.entries.length - pageSize));
            const endExclusive = Math.min(index.entries.length, start + pageSize);
            const readStart = Math.max(0, start - 1);
            return {
                displaySource: index.displaySource,
                found: true,
                hasOverreadContext: readStart < start,
                messages: index.entries
                    .slice(readStart, endExclusive)
                    .flatMap(indexedTranscriptEntryToMessages),
                offset: index.entries.length - endExclusive,
                totalMessages: index.entries.length,
                transcriptPath: artifact.path,
                transcriptSource: artifact.source,
            };
        }
        return {
            displaySource,
            found: false,
            hasOverreadContext: false,
            messages: [],
            offset: 0,
            totalMessages: activeTotalMessages,
        };
    }
}
async function readRecentSessionSnapshotFromPathAsync(filePath, opts, index, sessionId) {
    const lines = await readRecentTranscriptTailLinesAsync(filePath, opts, index.displaySource, sessionId);
    return parseRecentTranscriptTailSnapshot(lines, opts.maxMessages, index);
}
function indexedTranscriptEntryToMessage(entry) {
    return projectTranscriptEntryMessage(entry.record, entry.seq, entry.transcriptPosition);
}
function indexedTranscriptEntryToMessages(entry) {
    const message = indexedTranscriptEntryToMessage(entry);
    return message ? [message] : [];
}
export { resolveSessionTranscriptCandidates } from "./session-transcript-files.fs.js";
export function capArrayByJsonBytes(items, maxBytes, byteLength = jsonUtf8Bytes) {
    if (items.length === 0) {
        return { items, bytes: 2 };
    }
    const parts = items.map(byteLength);
    let bytes = 2 + parts.reduce((a, b) => a + b, 0) + (items.length - 1);
    let start = 0;
    while (bytes > maxBytes && start < items.length - 1) {
        bytes -= expectDefined(parts[start], "parts entry at start") + 1;
        start += 1;
    }
    const next = start > 0 ? items.slice(start) : items;
    return { items: next, bytes };
}
export async function resolveSessionHistoryTranscriptPathAsync(sessionId, storePath, sessionFile, opts) {
    return await new ArchivedTranscriptReader({
        agentId: opts?.agentId,
        sessionFile,
        sessionId,
        storePath,
    }).resolvePath({
        allowResetArchiveFallback: opts?.allowResetArchiveFallback,
    });
}
export async function readLatestSessionUsageFromTranscriptFileAsync(sessionId, storePath, sessionFile, agentId) {
    const filePath = findExistingTranscriptPath(sessionId, storePath, sessionFile, agentId);
    if (!filePath) {
        return null;
    }
    try {
        const stat = await fs.promises.stat(filePath);
        if (stat.size === 0) {
            return null;
        }
        const messages = [];
        for await (const line of streamSessionTranscriptLines(filePath)) {
            if (isOversizedTranscriptLine(line)) {
                continue;
            }
            try {
                const record = JSON.parse(line);
                if (!record.message ||
                    typeof record.message !== "object" ||
                    Array.isArray(record.message)) {
                    continue;
                }
                const message = record.message;
                const usage = message.usage && typeof message.usage === "object" && !Array.isArray(message.usage)
                    ? message.usage
                    : record.usage;
                messages.push({
                    ...message,
                    ...(typeof message.provider !== "string" && typeof record.provider === "string"
                        ? { provider: record.provider }
                        : {}),
                    ...(typeof message.model !== "string" && typeof record.model === "string"
                        ? { model: record.model }
                        : {}),
                    ...(usage && typeof usage === "object" && !Array.isArray(usage) ? { usage } : {}),
                });
            }
            catch {
                continue;
            }
        }
        return aggregateSessionTranscriptUsage(messages, "artifact");
    }
    catch {
        return null;
    }
}
export function buildSessionPreviewItems(messages, maxItems, maxChars) {
    const items = [];
    for (const message of messages) {
        const projected = projectSessionDisplayMessage(message, { maxChars });
        if (!projected) {
            continue;
        }
        items.push(projected);
    }
    if (items.length <= maxItems) {
        return items;
    }
    return items.slice(-maxItems);
}
