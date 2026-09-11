import { asNonNegativeFiniteNumber, asPositiveFiniteNumber, } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { countActiveDescendantRuns, getSessionDisplaySubagentRunByChildSessionKey, listSubagentRunsForController, } from "../agents/subagents/registry/subagent-registry-read.js";
import { RECENT_ENDED_SUBAGENT_CHILD_SESSION_MS, shouldKeepSubagentRunChildLink, } from "../agents/subagents/registry/subagent-run-liveness.js";
import { stripInboundMetadata } from "../auto-reply/reply/strip-inbound-meta.js";
import { isTerminalSessionStatus } from "../config/sessions.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { truncateUtf16Safe } from "../utils.js";
import { estimateUsageCost, resolveModelCostConfig, } from "../utils/usage-format.js";
import { createSessionRowModelCacheKey, } from "./session-utils-contracts.js";
const DERIVED_TITLE_MAX_LEN = 60;
function truncateTitle(text, maxLen) {
    if (text.length <= maxLen) {
        return text;
    }
    const cut = truncateUtf16Safe(text, maxLen - 1);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > maxLen * 0.6) {
        return cut.slice(0, lastSpace) + "…";
    }
    return cut + "…";
}
export function deriveSessionTitle(entry, firstUserMessage, externalDisplayName) {
    if (!entry) {
        return undefined;
    }
    const label = normalizeOptionalString(entry.label);
    if (label) {
        return label;
    }
    const displayName = normalizeOptionalString(externalDisplayName) ?? normalizeOptionalString(entry.displayName);
    if (displayName) {
        return displayName;
    }
    const subject = normalizeOptionalString(entry.subject);
    if (subject) {
        return subject;
    }
    // Transcript metadata is model-only; sanitize at the shared title boundary so
    // SQLite, file-backed sessions, and every session-list client stay consistent.
    const normalized = firstUserMessage
        ? stripInboundMetadata(firstUserMessage).replace(/\s+/g, " ").trim()
        : "";
    if (normalized) {
        return truncateTitle(normalized, DERIVED_TITLE_MAX_LEN);
    }
    // Derived titles are human content only; UI/TUI/ACP own key-based fallbacks,
    // which an id prefix here would mask.
    return undefined;
}
export function resolvePositiveNumber(value) {
    return asPositiveFiniteNumber(value);
}
export function deriveSessionUnread(entry) {
    // Creation starts unread tracking for modern rows without lighting up legacy
    // rows that predate durable creation provenance.
    const unreadBaselineAt = entry?.lastReadAt ?? entry?.createdAt;
    return (entry?.markedUnreadAt !== undefined ||
        (unreadBaselineAt !== undefined &&
            Math.max(entry?.lastInteractionAt ?? 0, entry?.lastActivityAt ?? 0) > unreadBaselineAt));
}
function isProjectableCompactionCheckpoint(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const checkpoint = value;
    return (Boolean(normalizeOptionalString(checkpoint.checkpointId)) &&
        typeof checkpoint.createdAt === "number" &&
        Number.isFinite(checkpoint.createdAt) &&
        (checkpoint.reason === "manual" ||
            checkpoint.reason === "auto-threshold" ||
            checkpoint.reason === "overflow-retry" ||
            checkpoint.reason === "timeout-retry"));
}
export function resolveProjectableCompactionCheckpoints(entry) {
    const checkpoints = entry?.compactionCheckpoints;
    if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
        return [];
    }
    return checkpoints.filter(isProjectableCompactionCheckpoint);
}
export function resolveLatestCompactionCheckpoint(checkpoints) {
    return checkpoints.reduce((latest, checkpoint) => !latest || checkpoint.createdAt > latest.createdAt ? checkpoint : latest, undefined);
}
export function buildCompactionCheckpointPreview(checkpoint) {
    if (!checkpoint) {
        return undefined;
    }
    const checkpointId = normalizeOptionalString(checkpoint.checkpointId);
    const createdAt = checkpoint.createdAt;
    const reason = checkpoint.reason;
    if (!checkpointId || typeof createdAt !== "number" || !Number.isFinite(createdAt)) {
        return undefined;
    }
    if (reason !== "manual" &&
        reason !== "auto-threshold" &&
        reason !== "overflow-retry" &&
        reason !== "timeout-retry") {
        return undefined;
    }
    return {
        checkpointId,
        createdAt,
        reason,
    };
}
function resolveModelCostConfigCached(provider, model, cfg, rowContext) {
    if (!rowContext) {
        return resolveModelCostConfig({ provider, model, config: cfg });
    }
    const key = createSessionRowModelCacheKey(provider, model);
    if (rowContext.modelCostConfigByModelRef.has(key)) {
        return rowContext.modelCostConfigByModelRef.get(key);
    }
    const value = resolveModelCostConfig({ provider, model, config: cfg });
    rowContext.modelCostConfigByModelRef.set(key, value);
    return value;
}
export function resolveEstimatedSessionCostUsd(params) {
    const explicitCostUsd = asNonNegativeFiniteNumber(params.explicitCostUsd ?? params.entry?.estimatedCostUsd);
    if (explicitCostUsd !== undefined) {
        return explicitCostUsd;
    }
    const input = resolvePositiveNumber(params.entry?.inputTokens);
    const output = resolvePositiveNumber(params.entry?.outputTokens);
    const cacheRead = resolvePositiveNumber(params.entry?.cacheRead);
    const cacheWrite = resolvePositiveNumber(params.entry?.cacheWrite);
    if (input === undefined &&
        output === undefined &&
        cacheRead === undefined &&
        cacheWrite === undefined) {
        return undefined;
    }
    const cost = resolveModelCostConfigCached(params.provider, params.model, params.cfg, params.rowContext);
    if (!cost) {
        return undefined;
    }
    const estimated = estimateUsageCost({
        usage: {
            ...(input !== undefined ? { input } : {}),
            ...(output !== undefined ? { output } : {}),
            ...(cacheRead !== undefined ? { cacheRead } : {}),
            ...(cacheWrite !== undefined ? { cacheWrite } : {}),
        },
        cost,
    });
    return asNonNegativeFiniteNumber(estimated);
}
const STALE_STORE_ONLY_CHILD_LINK_MS = 60 * 60 * 1000;
const SINGLE_ROW_CONTEXT_CACHE_MAX_ENTRIES = 64;
export function isFinitePositiveTimestamp(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}
export function shouldKeepStoreOnlyChildLink(entry, now) {
    if (isTerminalSessionStatus(entry.status) || isFinitePositiveTimestamp(entry.endedAt)) {
        const endedAt = isFinitePositiveTimestamp(entry.endedAt) ? entry.endedAt : entry.updatedAt;
        return (isFinitePositiveTimestamp(endedAt) && now - endedAt <= RECENT_ENDED_SUBAGENT_CHILD_SESSION_MS);
    }
    if (entry.status === "running" || isFinitePositiveTimestamp(entry.startedAt)) {
        return true;
    }
    // Store-only child links lack a live subagent registry entry. Keep recent
    // unknown-state rows visible briefly so reloads do not hide fresh children.
    return (isFinitePositiveTimestamp(entry.updatedAt) &&
        now - entry.updatedAt <= STALE_STORE_ONLY_CHILD_LINK_MS);
}
const singleRowChildSessionCandidateCache = new Map();
function rememberSingleRowChildSessionCandidateCacheEntry(storePath, entry) {
    if (singleRowChildSessionCandidateCache.has(storePath)) {
        singleRowChildSessionCandidateCache.delete(storePath);
    }
    singleRowChildSessionCandidateCache.set(storePath, entry);
    pruneMapToMaxSize(singleRowChildSessionCandidateCache, SINGLE_ROW_CONTEXT_CACHE_MAX_ENTRIES);
}
function buildStoreChildSessionCandidateIndex(store, selectedParents) {
    const childSessionsByKey = new Map();
    if (!store) {
        return childSessionsByKey;
    }
    for (const [key, entry] of Object.entries(store)) {
        if (!entry) {
            continue;
        }
        const parentKeys = [
            normalizeOptionalString(entry.spawnedBy),
            normalizeOptionalString(entry.parentSessionKey),
        ].filter((value) => Boolean(value) && value !== key);
        for (const parentKey of parentKeys) {
            if (!selectedParents || selectedParents.has(parentKey)) {
                addChildSessionKey(childSessionsByKey, parentKey, key);
            }
        }
    }
    return childSessionsByKey;
}
function singleRowChildSessionCacheMatches(cached, store) {
    const entries = Object.entries(store);
    return (entries.length === cached.entriesByKey.size &&
        entries.every(([key, entry]) => cached.entriesByKey.get(key) === entry));
}
export function getSingleRowChildSessionCandidates(params) {
    if (!params.store) {
        return new Map();
    }
    const cached = singleRowChildSessionCandidateCache.get(params.storePath);
    if (cached && singleRowChildSessionCacheMatches(cached, params.store)) {
        return cached.childSessionCandidatesByParentKey;
    }
    const childSessionCandidatesByParentKey = buildStoreChildSessionCandidateIndex(params.store);
    rememberSingleRowChildSessionCandidateCacheEntry(params.storePath, {
        // Exact read-only lookups rebuild a sparse record but borrow stable entry objects
        // from the SQLite snapshot. Compare those identities so the derived index survives.
        entriesByKey: new Map(Object.entries(params.store)),
        childSessionCandidatesByParentKey,
    });
    return childSessionCandidatesByParentKey;
}
export function resolveRuntimeChildSessionKeys(controllerSessionKey, now = Date.now(), subagentRuns) {
    const childSessionKeys = new Set();
    const controllerKey = controllerSessionKey.trim();
    const runs = subagentRuns
        ? (subagentRuns.runsByControllerSessionKey.get(controllerKey) ?? [])
        : listSubagentRunsForController(controllerSessionKey);
    for (const entry of runs) {
        const childSessionKey = normalizeOptionalString(entry.childSessionKey);
        if (!childSessionKey) {
            continue;
        }
        const latest = subagentRuns
            ? subagentRuns.getDisplaySubagentRun(childSessionKey)
            : getSessionDisplaySubagentRunByChildSessionKey(childSessionKey);
        if (!latest) {
            continue;
        }
        const latestControllerSessionKey = normalizeOptionalString(latest?.controllerSessionKey) ||
            normalizeOptionalString(latest?.requesterSessionKey);
        if (latestControllerSessionKey !== controllerSessionKey) {
            continue;
        }
        if (!shouldKeepSubagentRunChildLink(latest, {
            activeDescendants: subagentRuns
                ? subagentRuns.countActiveDescendantRuns(childSessionKey)
                : countActiveDescendantRuns(childSessionKey),
            now,
        })) {
            continue;
        }
        childSessionKeys.add(childSessionKey);
    }
    const childSessions = Array.from(childSessionKeys);
    return childSessions.length > 0 ? childSessions : undefined;
}
function addChildSessionKey(childSessionsByKey, parentKey, childKey) {
    const current = childSessionsByKey.get(parentKey);
    if (current) {
        if (!current.includes(childKey)) {
            current.push(childKey);
        }
        return;
    }
    childSessionsByKey.set(parentKey, [childKey]);
}
export function isCurrentSessionChildOwner(params) {
    // Live control supersedes stale spawnedBy, but explicit navigation lineage
    // remains authoritative so dashboard parents can discover controlled children.
    return (params.controllerSessionKey === params.ownerSessionKey ||
        normalizeOptionalString(params.entry.parentSessionKey) === params.ownerSessionKey);
}
/** Prepare only selected parents; a supplied candidate map retains exact-row cache ownership. */
export function buildStoreChildSessionIndex(params) {
    const children = new Map();
    if (params.keys.length === 0) {
        return children;
    }
    const candidates = params.candidates ?? buildStoreChildSessionCandidateIndex(params.store, new Set(params.keys));
    for (const key of params.keys) {
        const childKeys = resolveStoreChildSessionKeysFromCandidates({ ...params, key, candidates });
        if (childKeys) {
            children.set(key, childKeys);
        }
    }
    return children;
}
function resolveStoreChildSessionKeysFromCandidates(params) {
    const childSessionKeys = [];
    for (const childKey of params.candidates.get(params.key) ?? []) {
        if (params.excludedChildKeys?.has(childKey)) {
            continue;
        }
        const entry = params.store[childKey];
        if (!entry) {
            continue;
        }
        const latest = params.subagentRuns
            ? params.subagentRuns.getDisplaySubagentRun(childKey)
            : getSessionDisplaySubagentRunByChildSessionKey(childKey);
        if (latest) {
            const latestControllerSessionKey = normalizeOptionalString(latest.controllerSessionKey) ||
                normalizeOptionalString(latest.requesterSessionKey);
            const matchesOwner = isCurrentSessionChildOwner({
                entry,
                ownerSessionKey: params.key,
                controllerSessionKey: latestControllerSessionKey,
            });
            if (params.requireCurrentController && !matchesOwner) {
                continue;
            }
            if (!shouldKeepSubagentRunChildLink(latest, {
                activeDescendants: params.subagentRuns
                    ? params.subagentRuns.countActiveDescendantRuns(childKey)
                    : countActiveDescendantRuns(childKey),
                now: params.now,
            }) ||
                (latestControllerSessionKey && !matchesOwner)) {
                continue;
            }
            childSessionKeys.push(childKey);
            continue;
        }
        if (!shouldKeepStoreOnlyChildLink(entry, params.now)) {
            continue;
        }
        childSessionKeys.push(childKey);
    }
    return childSessionKeys.length > 0 ? childSessionKeys : undefined;
}
