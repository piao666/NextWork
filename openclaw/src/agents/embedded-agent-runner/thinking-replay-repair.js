/** Repairs persisted provider replay state after provider-confirmed rejection. */
import { stripCompactionReplayCheckpoint, } from "@openclaw/ai/transports";
import { emitSessionTranscriptUpdate } from "../../sessions/transcript-events.js";
import { log } from "./logger.js";
import { stripThinkingBlocksFromMessage } from "./thinking.js";
import { rewriteTranscriptEntriesInSessionManager } from "./transcript-rewrite.js";
function rewriteRejectedReplayInSessionManager(params, repair) {
    if (repair.replacements.length === 0) {
        return { repaired: false, repairedCount: 0, reason: repair.emptyReason };
    }
    const rewriteResult = rewriteTranscriptEntriesInSessionManager({
        sessionManager: params.sessionManager,
        replacements: repair.replacements,
    });
    if (!rewriteResult.changed) {
        return { repaired: false, repairedCount: 0, reason: rewriteResult.reason };
    }
    if (params.sessionFile) {
        emitSessionTranscriptUpdate({
            sessionFile: params.sessionFile,
            sessionKey: params.sessionKey,
            ...(params.agentId ? { agentId: params.agentId } : {}),
        });
    }
    log.warn(`[session-recovery] ${repair.logMessage}: repaired=${rewriteResult.rewrittenEntries} ` +
        `sessionKey=${params.sessionKey ?? params.sessionId ?? "unknown"}`);
    return {
        repaired: true,
        repairedCount: rewriteResult.rewrittenEntries,
        reason: rewriteResult.reason,
    };
}
export function repairRejectedThinkingReplayInSessionManager(params) {
    const replacements = [];
    for (const entry of params.sessionManager.getBranch()) {
        if (entry.type !== "message") {
            continue;
        }
        const replacement = stripThinkingBlocksFromMessage(entry.message);
        if (replacement === entry.message) {
            continue;
        }
        replacements.push({ entryId: entry.id, message: replacement });
    }
    return rewriteRejectedReplayInSessionManager(params, {
        replacements,
        emptyReason: "no thinking blocks on active branch",
        logMessage: "stripped thinking blocks after provider rejected replay",
    });
}
export function repairRejectedCompactionReplayInSessionManager(params) {
    const owner = params.sessionManager
        .getBranch()
        .findLast((entry) => entry.type === "message" &&
        entry.message.role === "assistant" &&
        (entry.message.providerReplay?.type === "openai-responses-compaction" ||
            entry.message.providerReplay?.type === "openai-responses-retained-compaction") &&
        entry.message.providerReplay.data === params.checkpoint.data &&
        (params.checkpoint.id === undefined ||
            entry.message.providerReplay.id === params.checkpoint.id));
    const replacements = owner?.type === "message" && owner.message.role === "assistant"
        ? [
            {
                entryId: owner.id,
                message: stripCompactionReplayCheckpoint(owner.message),
            },
        ]
        : [];
    return rewriteRejectedReplayInSessionManager(params, {
        replacements,
        emptyReason: "no OpenAI Responses compaction checkpoint on active branch",
        logMessage: "stripped compaction checkpoint after provider rejected replay",
    });
}
