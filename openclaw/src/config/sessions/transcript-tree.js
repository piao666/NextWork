// Transcript tree helpers keep append-only leaf controls consistent across readers.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { readNonBlankString as readNonEmptyString } from "@openclaw/normalization-core/string-coerce";
function isCanonicalSessionEntryType(value) {
    switch (value) {
        case "message":
        case "thinking_level_change":
        case "model_change":
        case "compaction":
        case "reset":
        case "branch_summary":
        case "custom":
        case "custom_message":
        case "label":
        case "session_info":
            return true;
        default:
            return false;
    }
}
export function isCanonicalSessionTranscriptEntry(record) {
    return isRecord(record) && isCanonicalSessionEntryType(record.type);
}
export function isSessionTranscriptSideAppendEntry(record) {
    return isCanonicalSessionTranscriptEntry(record) && record.appendMode === "side";
}
export function isSessionTranscriptLeafControl(record) {
    return (isRecord(record) &&
        record.type === "leaf" &&
        parseSessionTranscriptTreeEntry(record) !== undefined);
}
/**
 * Parse one parent-linked transcript row.
 *
 * Leaf rows are navigation controls: they select targetId as the active leaf,
 * and descendants that reference the marker continue through that same target.
 */
export function parseSessionTranscriptTreeEntry(record) {
    if (!isRecord(record) || record.type === "session" || !Object.hasOwn(record, "parentId")) {
        return undefined;
    }
    const id = readNonEmptyString(record.id);
    const parentId = record.parentId === null ? null : (readNonEmptyString(record.parentId) ?? undefined);
    if (!id || parentId === undefined) {
        return undefined;
    }
    if (record.type === "leaf") {
        const targetId = record.targetId === null ? null : (readNonEmptyString(record.targetId) ?? undefined);
        const appendParentId = record.appendParentId === undefined
            ? targetId
            : record.appendParentId === null
                ? null
                : (readNonEmptyString(record.appendParentId) ?? undefined);
        const appendMode = record.appendMode === undefined ? undefined : record.appendMode === "side" ? "side" : null;
        return targetId === undefined || appendParentId === undefined || appendMode === null
            ? undefined
            : {
                id,
                parentId: targetId,
                leafId: targetId,
                appendParentId,
                ...(appendMode ? { appendMode } : {}),
            };
    }
    return {
        id,
        parentId,
        leafId: isCanonicalSessionTranscriptEntry(record) && record.appendMode !== "side" ? id : undefined,
        appendParentId: id,
        ...(record.appendMode === "side" ? { appendMode: record.appendMode } : {}),
    };
}
function parseParentlessCanonicalEntry(record, parentId) {
    if (!isCanonicalSessionTranscriptEntry(record) || Object.hasOwn(record, "parentId")) {
        return undefined;
    }
    const id = readNonEmptyString(record.id);
    return id
        ? {
            id,
            parentId,
            leafId: record.appendMode === "side" ? undefined : id,
            appendParentId: id,
            ...(record.appendMode === "side" ? { appendMode: record.appendMode } : {}),
        }
        : undefined;
}
function resolveCanonicalParentId(parentId, byId) {
    const seen = new Set();
    let currentId = parentId;
    while (currentId !== null) {
        if (seen.has(currentId)) {
            return currentId;
        }
        seen.add(currentId);
        const parent = byId.get(currentId);
        if (!parent || !isSessionTranscriptLeafControl(parent.entry)) {
            return currentId;
        }
        // Leaf controls are omitted from selected paths, so descendants must point
        // through the marker to its normalized visible parent.
        currentId = parent.parentId;
    }
    return null;
}
/**
 * Resolve transcript navigation state in file order.
 *
 * Current-version transcripts can contain parentless canonical rows written by
 * older appenders. Treat those rows as a linear continuation of the current
 * append cursor so a later leaf control can still address their full history.
 */
export function scanSessionTranscriptTree(entries) {
    const nodes = [];
    const byId = new Map();
    let leafId = null;
    let appendParentId = null;
    let hasLeafControl = false;
    let hasLeafUpdate = false;
    let hasExplicitLeafUpdate = false;
    let hasInvalidLeafControl = false;
    let latestResetId;
    const resetDescendantIds = new Set();
    const invalidLeafControlIds = new Set();
    let nextIndex = 0;
    for (const entry of entries) {
        const index = nextIndex++;
        let explicitTreeEntry = parseSessionTranscriptTreeEntry(entry);
        if (latestResetId &&
            leafId !== null &&
            explicitTreeEntry?.leafId !== undefined &&
            isSessionTranscriptLeafControl(entry) &&
            (explicitTreeEntry.leafId === null || !resetDescendantIds.has(explicitTreeEntry.leafId))) {
            explicitTreeEntry = {
                ...explicitTreeEntry,
                parentId: leafId,
                leafId,
                appendParentId: leafId,
            };
        }
        const isKnownLeafReference = (id) => id === null || (byId.has(id) && !invalidLeafControlIds.has(id));
        const invalidLeafControl = explicitTreeEntry?.leafId !== undefined &&
            isSessionTranscriptLeafControl(entry) &&
            (!isKnownLeafReference(explicitTreeEntry.leafId) ||
                !isKnownLeafReference(explicitTreeEntry.appendParentId));
        if (invalidLeafControl && explicitTreeEntry) {
            hasInvalidLeafControl = true;
            invalidLeafControlIds.add(explicitTreeEntry.id);
            const rawParentId = entry.parentId;
            const node = {
                ...explicitTreeEntry,
                parentId: rawParentId,
                leafId: undefined,
                appendParentId,
                entry,
                index,
            };
            // Invalid controls are transparent structural markers. Descendants can
            // repair through their raw parent, but navigation state does not change.
            nodes.push(node);
            byId.set(node.id, node);
            continue;
        }
        let treeEntry = explicitTreeEntry ?? parseParentlessCanonicalEntry(entry, leafId);
        if (treeEntry && isCanonicalSessionTranscriptEntry(entry)) {
            const canonicalParentIsStale = explicitTreeEntry &&
                treeEntry.parentId !== null &&
                !byId.has(treeEntry.parentId) &&
                leafId !== null;
            const crossesResetBoundary = latestResetId !== undefined &&
                treeEntry.appendMode !== "side" &&
                (treeEntry.parentId === null || !resetDescendantIds.has(treeEntry.parentId));
            const logicalParentId = crossesResetBoundary
                ? leafId
                : treeEntry.appendMode !== "side" && canonicalParentIsStale
                    ? leafId
                    : explicitTreeEntry &&
                        treeEntry.appendMode !== "side" &&
                        treeEntry.parentId === appendParentId &&
                        leafId !== appendParentId
                        ? leafId
                        : treeEntry.parentId;
            const normalizedParentId = resolveCanonicalParentId(logicalParentId, byId);
            if (normalizedParentId !== treeEntry.parentId) {
                // The raw cursor can belong to plugin metadata, an inactive branch, or
                // an omitted leaf marker. Keep physical append state separate from the
                // visible ancestry consumed by context builders.
                treeEntry = { ...treeEntry, parentId: normalizedParentId };
            }
        }
        if (!treeEntry) {
            continue;
        }
        const node = { ...treeEntry, entry, index };
        nodes.push(node);
        byId.set(node.id, node);
        if (isRecord(entry) && entry.type === "reset") {
            latestResetId = node.id;
            resetDescendantIds.clear();
            resetDescendantIds.add(node.id);
        }
        else if (latestResetId !== undefined &&
            node.parentId !== null &&
            resetDescendantIds.has(node.parentId)) {
            resetDescendantIds.add(node.id);
        }
        appendParentId = node.appendParentId;
        if (node.leafId !== undefined) {
            leafId = node.leafId;
            hasLeafUpdate = true;
            if (explicitTreeEntry) {
                hasExplicitLeafUpdate = true;
            }
        }
        if (isSessionTranscriptLeafControl(entry)) {
            hasLeafControl = true;
        }
    }
    return {
        nodes,
        byId,
        leafId,
        appendParentId,
        hasLeafControl,
        hasLeafUpdate,
        hasExplicitLeafUpdate,
        hasInvalidLeafControl,
    };
}
export function selectSessionTranscriptActiveEntries(params) {
    const records = params.entries.map(params.recordOf);
    const tree = params.tree ?? scanSessionTranscriptTree(records);
    if (params.failClosedOnInvalidLeafControl === true && tree.hasInvalidLeafControl) {
        return [];
    }
    if (!tree.hasExplicitLeafUpdate) {
        return [...params.entries];
    }
    const activePath = selectSessionTranscriptTreePathNodes(tree, tree.leafId);
    const activeEntries = activePath.flatMap((node) => {
        const entry = params.entries[node.index];
        return entry === undefined ? [] : [entry];
    });
    const firstActiveNode = activePath[0];
    for (let index = (firstActiveNode?.index ?? 0) - 1; index >= 0; index -= 1) {
        const record = records[index];
        if (!isRecord(record) || (record.type !== "compaction" && record.type !== "reset")) {
            continue;
        }
        const entry = params.entries[index];
        if (entry === undefined) {
            return activeEntries;
        }
        if (record.type === "reset") {
            const resetId = readNonEmptyString(record.id);
            const firstKeptEntryId = readNonEmptyString(record.firstKeptEntryId);
            if (resetId && firstKeptEntryId) {
                const resetPath = selectSessionTranscriptTreePathNodes(tree, resetId);
                const keptStart = resetPath.findIndex((node) => node.id === firstKeptEntryId);
                if (keptStart >= 0) {
                    const retainedResetPath = resetPath.slice(keptStart).flatMap((node) => {
                        const retained = params.entries[node.index];
                        return retained === undefined ? [] : [retained];
                    });
                    return [...retainedResetPath, ...activeEntries];
                }
            }
        }
        return [entry, ...activeEntries];
    }
    return activeEntries;
}
/** Select one normalized path, retaining a reachable suffix after missing ancestors. */
export function selectSessionTranscriptTreePathNodes(tree, leafId) {
    if (leafId === null) {
        return [];
    }
    const path = [];
    const seen = new Set();
    let currentId = leafId;
    while (currentId) {
        if (seen.has(currentId)) {
            return [];
        }
        seen.add(currentId);
        const current = tree.byId.get(currentId);
        if (!current) {
            break;
        }
        if (!isSessionTranscriptLeafControl(current.entry)) {
            path.push(current);
        }
        currentId = current.parentId;
    }
    return path.toReversed();
}
/** Merge normalized paths in original file order and expose their retained parent links. */
export function mergeSessionTranscriptTreePaths(paths) {
    const selectedById = new Map();
    for (const path of paths) {
        let selectedParentId = null;
        for (const node of path) {
            selectedById.set(node.id, { ...node, selectedParentId });
            selectedParentId = node.id;
        }
    }
    return [...selectedById.values()].toSorted((left, right) => left.index - right.index);
}
/**
 * Build a copy-safe branch from the visible path and the opaque append suffix.
 *
 * Hidden canonical append ancestors must not leak into forks or repairs. Keep
 * only opaque cursor records after the last canonical ancestor and reparent
 * that suffix onto the selected visible path.
 */
export function mergeSessionTranscriptVisiblePathWithOpaqueAppendPath(params) {
    const nodes = mergeSessionTranscriptTreePaths([params.visiblePath]);
    const selectedIds = new Set(nodes.map((node) => node.id));
    const opaqueSuffix = [];
    for (let index = params.appendPath.length - 1; index >= 0; index -= 1) {
        const node = params.appendPath[index];
        if (!node || selectedIds.has(node.id) || isCanonicalSessionTranscriptEntry(node.entry)) {
            break;
        }
        opaqueSuffix.unshift(node);
    }
    let selectedParentId = nodes.at(-1)?.id ?? null;
    for (const node of opaqueSuffix) {
        nodes.push({ ...node, selectedParentId });
        selectedIds.add(node.id);
        selectedParentId = node.id;
    }
    return {
        nodes,
        appendParentId: params.appendParentId === null
            ? null
            : selectedIds.has(params.appendParentId)
                ? params.appendParentId
                : (nodes.at(-1)?.id ?? null),
    };
}
/**
 * Select the effective branch only when the transcript contains leaf controls.
 *
 * Legacy flat readers can keep their existing behavior when this returns
 * undefined. Once navigation controls exist, returning the selected path keeps
 * side branches out of prompts and hooks even after later active-branch appends.
 */
export function selectSessionTranscriptLeafControlledPath(entries) {
    const tree = scanSessionTranscriptTree(entries);
    if (!tree.hasLeafControl) {
        return undefined;
    }
    return selectSessionTranscriptActiveEntries({ entries, recordOf: (entry) => entry, tree }).map((entry) => {
        const node = isRecord(entry) ? tree.byId.get(readNonEmptyString(entry.id) ?? "") : undefined;
        if (!node || !isRecord(entry) || entry.parentId === node.parentId) {
            return entry;
        }
        // Consumers rebuild context from the selected entries, so preserve the
        // logical ancestry normalized while scanning disjoint append cursors.
        return Object.assign({}, entry, { parentId: node.parentId });
    });
}
