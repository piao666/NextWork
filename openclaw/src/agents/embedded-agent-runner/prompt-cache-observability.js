/**
 * Tracks prompt-cache snapshot changes for observability diagnostics.
 */
import crypto from "node:crypto";
import { sortPromptCacheToolsByName, splitSystemPromptCacheBoundary, } from "@openclaw/ai/internal/shared";
import { stableStringify } from "@openclaw/normalization-core";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { pruneMapToMaxSize } from "../../infra/map-size.js";
const trackers = new Map();
const MAX_TRACKERS = 512;
const MAX_TOOL_SCHEMA_FINGERPRINT_DEPTH = 24;
const MAX_TOOL_SCHEMA_FINGERPRINT_NODES = 2048;
const MAX_TOOL_SCHEMA_FINGERPRINT_ENTRIES = 128;
const MAX_TOOL_SCHEMA_FINGERPRINT_STRING_CHARS = 4096;
const MIN_CACHE_BREAK_TOKEN_DROP = 1000;
const MAX_STABLE_CACHE_READ_RATIO = 0.95;
function digestText(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}
function buildTrackerKey(params) {
    const promptCacheKey = params.promptCacheKey?.trim();
    if (promptCacheKey) {
        return promptCacheKey;
    }
    return params.sessionKey?.trim() || params.sessionId;
}
function normalizeToolSchemaFingerprint(value, state, depth = 0) {
    if (depth >= MAX_TOOL_SCHEMA_FINGERPRINT_DEPTH || state.remainingNodes <= 0) {
        return "[schema fingerprint limit]";
    }
    state.remainingNodes -= 1;
    if (value === null || typeof value === "boolean") {
        return value;
    }
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : "[non-finite number]";
    }
    if (typeof value === "string") {
        return truncateUtf16Safe(value, MAX_TOOL_SCHEMA_FINGERPRINT_STRING_CHARS);
    }
    if (typeof value !== "object") {
        return `[${typeof value}]`;
    }
    if (state.stack.has(value)) {
        return "[circular schema]";
    }
    state.stack.add(value);
    try {
        if (Array.isArray(value)) {
            const entries = value
                .slice(0, MAX_TOOL_SCHEMA_FINGERPRINT_ENTRIES)
                .map((entry) => normalizeToolSchemaFingerprint(entry, state, depth + 1));
            if (value.length > MAX_TOOL_SCHEMA_FINGERPRINT_ENTRIES) {
                entries.push({ omitted: value.length - MAX_TOOL_SCHEMA_FINGERPRINT_ENTRIES });
            }
            return entries;
        }
        const record = value;
        const keys = [];
        for (const key in record) {
            if (!Object.hasOwn(record, key)) {
                continue;
            }
            // A schema above this limit receives one order-independent marker. Do
            // not materialize or sort an attacker-controlled complete key list.
            if (keys.length >= MAX_TOOL_SCHEMA_FINGERPRINT_ENTRIES) {
                return "[schema key limit]";
            }
            keys.push(key);
        }
        keys.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
        // Schema property names are untrusted; a null prototype keeps "__proto__"
        // as an own fingerprinted key instead of invoking a prototype setter.
        const entries = Object.create(null);
        for (const key of keys) {
            try {
                entries[key] = normalizeToolSchemaFingerprint(record[key], state, depth + 1);
            }
            catch {
                entries[key] = "[unreadable schema value]";
            }
        }
        return entries;
    }
    catch {
        return "[unreadable schema]";
    }
    finally {
        state.stack.delete(value);
    }
}
function buildToolDigest(tools) {
    // Cache identity includes the exact visible descriptor, not just its name;
    // canonical ordering prevents discovery order from looking like a break.
    return digestText(stableStringify(sortPromptCacheToolsByName(tools)));
}
function setTracker(key, tracker) {
    if (trackers.has(key)) {
        trackers.delete(key);
    }
    else if (trackers.size >= MAX_TRACKERS) {
        pruneMapToMaxSize(trackers, MAX_TRACKERS - 1);
    }
    trackers.set(key, tracker);
}
function diffSnapshots(previous, next) {
    const changes = [];
    if (previous.provider !== next.provider || previous.modelId !== next.modelId) {
        changes.push({
            code: "model",
            detail: `${previous.provider}/${previous.modelId} -> ${next.provider}/${next.modelId}`,
        });
    }
    else if ((previous.modelApi ?? null) !== (next.modelApi ?? null)) {
        changes.push({
            code: "model",
            detail: `${previous.modelApi ?? "unknown"} -> ${next.modelApi ?? "unknown"}`,
        });
    }
    if (previous.cacheRetention !== next.cacheRetention) {
        changes.push({
            code: "cacheRetention",
            detail: `${previous.cacheRetention ?? "default"} -> ${next.cacheRetention ?? "default"}`,
        });
    }
    if (previous.transport !== next.transport) {
        changes.push({
            code: "transport",
            detail: `${previous.transport ?? "default"} -> ${next.transport ?? "default"}`,
        });
    }
    if (previous.streamStrategy !== next.streamStrategy) {
        changes.push({
            code: "streamStrategy",
            detail: `${previous.streamStrategy} -> ${next.streamStrategy}`,
        });
    }
    if (previous.systemPromptDigest !== next.systemPromptDigest) {
        changes.push({
            code: "systemPrompt",
            detail: "system prompt digest changed",
        });
    }
    if (previous.toolDigest !== next.toolDigest) {
        changes.push({
            code: "tools",
            detail: previous.toolCount === next.toolCount
                ? "tool set changed with same count"
                : `${previous.toolCount} -> ${next.toolCount} tools`,
        });
    }
    return changes.length > 0 ? changes : null;
}
export function collectPromptCacheTools(tools) {
    const snapshots = [];
    for (const tool of tools) {
        try {
            const name = tool.name?.trim();
            if (!name) {
                continue;
            }
            const snapshot = { name };
            try {
                if (typeof tool.description === "string") {
                    snapshot.descriptionDigest = digestText(tool.description);
                }
            }
            catch {
                snapshot.descriptionDigest = digestText("[unreadable tool description]");
            }
            try {
                if (tool.parameters !== undefined) {
                    snapshot.schemaDigest = digestText(stableStringify(normalizeToolSchemaFingerprint(tool.parameters, {
                        remainingNodes: MAX_TOOL_SCHEMA_FINGERPRINT_NODES,
                        stack: new WeakSet(),
                    })));
                }
            }
            catch {
                snapshot.schemaDigest = digestText("[unreadable tool schema]");
            }
            snapshots.push(snapshot);
        }
        catch {
            continue;
        }
    }
    return sortPromptCacheToolsByName(snapshots);
}
export function beginPromptCacheObservation(params) {
    const key = buildTrackerKey(params);
    const tools = sortPromptCacheToolsByName(params.tools);
    const snapshot = {
        provider: params.provider,
        modelId: params.modelId,
        modelApi: params.modelApi,
        cacheRetention: params.cacheRetention,
        streamStrategy: params.streamStrategy,
        transport: params.transport,
        systemPromptDigest: digestText(splitSystemPromptCacheBoundary(params.systemPrompt)?.stablePrefix ?? params.systemPrompt),
        toolDigest: buildToolDigest(tools),
        toolCount: tools.length,
        toolNames: tools.map((tool) => tool.name),
    };
    const previous = trackers.get(key);
    const changes = previous ? diffSnapshots(previous.snapshot, snapshot) : null;
    setTracker(key, {
        snapshot,
        lastCacheRead: previous?.lastCacheRead ?? null,
        pendingChanges: changes,
    });
    return {
        snapshot,
        changes,
        previousCacheRead: previous?.lastCacheRead ?? null,
    };
}
export function recordAggregateTruncation(params) {
    const tracker = trackers.get(buildTrackerKey(params));
    const changes = tracker?.pendingChanges ?? [];
    if (!tracker || changes.some((change) => change.code === "aggregateToolResultTruncation")) {
        return;
    }
    tracker.pendingChanges = [
        ...changes,
        {
            code: "aggregateToolResultTruncation",
            detail: "aggregate tool-result truncation changed provider prompt",
        },
    ];
}
export function completePromptCacheObservation(params) {
    const key = buildTrackerKey(params);
    const tracker = trackers.get(key);
    if (!tracker) {
        return null;
    }
    const cacheRead = params.usage?.cacheRead;
    if (typeof cacheRead !== "number" || !Number.isFinite(cacheRead)) {
        tracker.pendingChanges = null;
        return null;
    }
    const previousCacheRead = tracker.lastCacheRead;
    tracker.lastCacheRead = cacheRead;
    if (previousCacheRead == null || previousCacheRead <= 0) {
        tracker.pendingChanges = null;
        return null;
    }
    const tokenDrop = previousCacheRead - cacheRead;
    const hasMeaningfulDrop = cacheRead < previousCacheRead * MAX_STABLE_CACHE_READ_RATIO &&
        tokenDrop >= MIN_CACHE_BREAK_TOKEN_DROP;
    const result = hasMeaningfulDrop
        ? {
            previousCacheRead,
            cacheRead,
            changes: tracker.pendingChanges,
        }
        : null;
    tracker.pendingChanges = null;
    return result;
}
