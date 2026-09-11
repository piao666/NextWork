import { isSessionContextMetadataEntry } from "../../sessions/session-manager-codec.js";
import { resolveMessageMergeStrategy, } from "./message-merge-strategy.js";
function findTrailingMessageEntryForOrphanRepair(sessionManager) {
    const visited = new Set();
    const trailingEntries = [];
    let entry = sessionManager.getLeafEntry();
    while (entry && isSessionContextMetadataEntry(entry)) {
        if (visited.has(entry.id)) {
            return undefined;
        }
        visited.add(entry.id);
        trailingEntries.push(entry);
        entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
    }
    return entry?.type === "message"
        ? { messageEntry: entry, trailingEntries: trailingEntries.toReversed() }
        : undefined;
}
function appendTrailingEntryForOrphanRepair(sessionManager, entry, replayedEntryIds) {
    if (entry.type === "thinking_level_change") {
        replayedEntryIds.set(entry.id, sessionManager.appendThinkingLevelChange(entry.thinkingLevel));
        return;
    }
    if (entry.type === "model_change") {
        replayedEntryIds.set(entry.id, sessionManager.appendModelChange(entry.provider, entry.modelId));
        return;
    }
    if (entry.type === "custom") {
        replayedEntryIds.set(entry.id, sessionManager.appendCustomEntry(entry.customType, entry.data));
        return;
    }
    if (entry.type === "session_info") {
        replayedEntryIds.set(entry.id, sessionManager.appendSessionInfo(entry.name ?? ""));
        return;
    }
    if (entry.type === "label") {
        const replayedTargetId = replayedEntryIds.get(entry.targetId);
        if (!replayedTargetId && !sessionManager.getEntry(entry.targetId)) {
            return;
        }
        const targetId = replayedTargetId ?? entry.targetId;
        replayedEntryIds.set(entry.id, sessionManager.appendLabelChange(targetId, entry.label));
    }
}
export function replayTrailingEntriesForOrphanRepair(sessionManager, trailingEntries) {
    const replayedEntryIds = new Map();
    for (const entry of trailingEntries) {
        appendTrailingEntryForOrphanRepair(sessionManager, entry, replayedEntryIds);
    }
}
function isUserSessionMessageEntry(entry) {
    return entry.message.role === "user";
}
export function resolveOrphanRepairPlan(params) {
    const candidate = findTrailingMessageEntryForOrphanRepair(params.sessionManager);
    if (!candidate || !isUserSessionMessageEntry(candidate.messageEntry)) {
        return undefined;
    }
    const strategy = resolveMessageMergeStrategy();
    const merge = strategy.mergeOrphanedTrailingUserPrompt({
        prompt: params.prompt,
        trigger: params.trigger,
        leafMessage: candidate.messageEntry.message,
    });
    return {
        contextEnginePrompt: merge.prompt,
        messageEntry: candidate.messageEntry,
        trailingEntries: candidate.trailingEntries,
        strategy,
        removeLeaf: merge.removeLeaf,
    };
}
