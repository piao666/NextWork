/**
 * Subagent list builder.
 *
 * Combines live registry runs and persisted session metadata for sessions_list/subagents views.
 */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { resolveSubagentLabel, sortSubagentRuns, } from "../../../auto-reply/reply/subagents-utils.js";
import { resolveSessionStorePathCore } from "../../../config/sessions/paths.js";
import { listSessionEntriesReadOnly } from "../../../config/sessions/session-accessor.js";
import { formatDurationCompact } from "../../../infra/format-time/format-duration.js";
import { parseAgentSessionKey } from "../../../routing/session-key.js";
import { formatTokenUsageDisplay, resolveTotalTokens, truncateLine, } from "../../../shared/subagents-format.js";
import { resolveModelDisplayName, resolveModelDisplayRef } from "../../model-selection-display.js";
import { subagentRuns } from "./subagent-registry-memory.js";
import { buildSubagentRunReadIndexFromRuns } from "./subagent-registry-queries.js";
import { getSubagentSessionRuntimeMs, getSubagentSessionStartedAt, } from "./subagent-registry-read.js";
import { getSubagentRunsSnapshotForRead } from "./subagent-registry-state.js";
import { isLiveUnendedSubagentRun, shouldKeepSubagentRunChildLink, } from "./subagent-run-liveness.js";
import { resolveSubagentDisplayStatus } from "./subagent-session-metrics.js";
function resolveStorePathForKey(cfg, parsed) {
    return resolveSessionStorePathCore(cfg.session?.store, {
        agentId: parsed?.agentId,
    });
}
/** Resolve persisted session metadata for a session key, caching per store path. */
export function resolveSessionEntryForKey(params) {
    const parsed = parseAgentSessionKey(params.key);
    const storePath = resolveStorePathForKey(params.cfg, parsed);
    let store = params.cache.get(storePath);
    if (!store) {
        store = Object.fromEntries(listSessionEntriesReadOnly({ storePath, clone: false }).map(({ sessionKey, entry }) => [
            sessionKey,
            entry,
        ]));
        params.cache.set(storePath, store);
    }
    return {
        storePath,
        entry: store[params.key],
    };
}
/** Build child-session indexes from the latest run associated with each child key. */
function buildLatestSubagentRunIndex(runs, options) {
    const now = options?.now ?? Date.now();
    const readIndex = buildSubagentRunReadIndexFromRuns({ runs, now });
    const latestByChildSessionKey = new Map(readIndex.latestRunsByChildSessionKey);
    const childSessionsByController = new Map();
    for (const [childSessionKey, entry] of latestByChildSessionKey.entries()) {
        const controllerSessionKey = entry.controllerSessionKey?.trim() || entry.requesterSessionKey?.trim();
        if (!controllerSessionKey) {
            continue;
        }
        if (!shouldKeepSubagentRunChildLink(entry, {
            activeDescendants: readIndex.countActiveDescendantRuns(childSessionKey),
            now,
        })) {
            // Completed child links age out unless active descendants still depend on
            // the controller relationship.
            continue;
        }
        const existing = childSessionsByController.get(controllerSessionKey);
        if (existing) {
            existing.push(childSessionKey);
            continue;
        }
        childSessionsByController.set(controllerSessionKey, [childSessionKey]);
    }
    for (const [controllerSessionKey, childSessions] of childSessionsByController) {
        childSessionsByController.set(controllerSessionKey, childSessions.toSorted());
    }
    return {
        latestByChildSessionKey,
        childSessionsByController,
        readIndex,
    };
}
/** Return whether a run should be shown in the active subagent section. */
function isActiveSubagentRun(entry, pendingDescendantCount) {
    return isLiveUnendedSubagentRun(entry) || pendingDescendantCount(entry.childSessionKey) > 0;
}
function resolveModelRef(entry, fallbackModel) {
    return resolveModelDisplayRef({
        runtimeProvider: entry?.modelProvider,
        runtimeModel: entry?.model,
        overrideProvider: entry?.providerOverride,
        overrideModel: entry?.modelOverride,
        fallbackModel,
    });
}
function resolveModelDisplay(entry, fallbackModel) {
    return resolveModelDisplayName({
        runtimeProvider: entry?.modelProvider,
        runtimeModel: entry?.model,
        overrideProvider: entry?.providerOverride,
        overrideModel: entry?.modelOverride,
        fallbackModel,
    });
}
function buildListText(params) {
    const lines = [];
    lines.push("active subagents:");
    if (params.active.length === 0) {
        lines.push("(none)");
    }
    else {
        lines.push(...params.active.map((entry) => entry.line));
    }
    lines.push("");
    lines.push(`recent (last ${params.recentMinutes}m):`);
    if (params.recent.length === 0) {
        lines.push("(none)");
    }
    else {
        lines.push(...params.recent.map((entry) => entry.line));
    }
    return lines.join("\n");
}
/** Build structured and text views for active and recent subagent runs. */
export function buildSubagentList(params) {
    const now = Date.now();
    const recentCutoff = now - params.recentMinutes * 60000;
    const dedupedRuns = [];
    const seenChildSessionKeys = new Set();
    for (const entry of sortSubagentRuns(params.runs)) {
        if (seenChildSessionKeys.has(entry.childSessionKey)) {
            continue;
        }
        // Multiple records can point at one child session after steering or retry;
        // the sorted first entry is the display authority.
        seenChildSessionKeys.add(entry.childSessionKey);
        dedupedRuns.push(entry);
    }
    const cache = new Map();
    const snapshot = getSubagentRunsSnapshotForRead(subagentRuns);
    const { childSessionsByController, readIndex } = buildLatestSubagentRunIndex(snapshot);
    const pendingDescendantCount = (sessionKey) => readIndex.countPendingDescendantRuns(sessionKey);
    let index = 1;
    const buildListEntry = (entry, runtimeMs) => {
        const sessionEntry = resolveSessionEntryForKey({
            cfg: params.cfg,
            key: entry.childSessionKey,
            cache,
        }).entry;
        const totalTokens = resolveTotalTokens(sessionEntry);
        const usageText = formatTokenUsageDisplay(sessionEntry);
        const pendingDescendants = pendingDescendantCount(entry.childSessionKey);
        const status = resolveSubagentDisplayStatus(entry, pendingDescendants);
        const childSessions = childSessionsByController.get(entry.childSessionKey) ?? [];
        const runtime = formatDurationCompact(runtimeMs) ?? "n/a";
        const label = truncateLine(resolveSubagentLabel(entry), 48);
        const task = truncateLine(entry.task.trim(), params.taskMaxChars ?? 72);
        const taskName = entry.taskName?.trim();
        const taskNamePrefix = taskName ? `${taskName}: ` : "";
        const line = `${index}. ${taskNamePrefix}${label} (${resolveModelDisplay(sessionEntry, entry.model)}, ${runtime}${usageText ? `, ${usageText}` : ""}) ${status}${normalizeLowercaseStringOrEmpty(task) !== normalizeLowercaseStringOrEmpty(label) ? ` - ${task}` : ""}`;
        const view = {
            index,
            line,
            runId: entry.runId,
            sessionKey: entry.childSessionKey,
            ...(taskName ? { taskName } : {}),
            label,
            task,
            status,
            pendingDescendants,
            runtime,
            runtimeMs,
            ...(childSessions.length > 0 ? { childSessions } : {}),
            model: resolveModelRef(sessionEntry, entry.model),
            totalTokens,
            startedAt: getSubagentSessionStartedAt(entry),
            ...(entry.execution.endedAt ? { endedAt: entry.execution.endedAt } : {}),
        };
        index += 1;
        return view;
    };
    const active = dedupedRuns
        .filter((entry) => isActiveSubagentRun(entry, pendingDescendantCount))
        .map((entry) => buildListEntry(entry, getSubagentSessionRuntimeMs(entry, now) ?? 0));
    const recent = dedupedRuns
        .filter((entry) => !isActiveSubagentRun(entry, pendingDescendantCount) &&
        Boolean(entry.execution.endedAt) &&
        (entry.execution.endedAt ?? 0) >= recentCutoff)
        .map((entry) => buildListEntry(entry, getSubagentSessionRuntimeMs(entry, entry.execution.endedAt ?? now) ?? 0));
    return {
        total: dedupedRuns.length,
        active,
        recent,
        text: buildListText({ active, recent, recentMinutes: params.recentMinutes }),
    };
}
