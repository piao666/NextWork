import { formatSqliteSessionFileMarker } from "../../config/sessions/legacy-sqlite-marker.js";
import { createFileBackedCompactionCheckpointStore, readSessionLeafStateFromTranscriptAsync, resolveCompactionCheckpointTranscriptPosition, resolveSessionCompactionCheckpointReason, } from "../../gateway/session-compaction-checkpoints.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { log } from "./logger.js";
export const compactionCheckpointStore = createFileBackedCompactionCheckpointStore();
export async function persistCompactionCheckpoint(params) {
    if (!params.config || !params.sessionKey || !params.snapshot) {
        return false;
    }
    try {
        const transcriptState = await readSessionLeafStateFromTranscriptAsync(params.sessionTarget ?? params.sessionFile);
        const checkpointPosition = resolveCompactionCheckpointTranscriptPosition({
            preferredLeafId: params.leafId,
            transcriptState,
        });
        const stored = await compactionCheckpointStore.persistCheckpoint({
            cfg: params.config,
            ...(params.sessionTarget?.agentId ? { agentId: params.sessionTarget.agentId } : {}),
            sessionKey: params.sessionKey,
            sessionId: params.sessionId,
            reason: resolveSessionCompactionCheckpointReason({ trigger: params.trigger }),
            snapshot: params.snapshot,
            summary: params.summary,
            firstKeptEntryId: params.firstKeptEntryId,
            tokensBefore: params.tokensBefore,
            tokensAfter: params.tokensAfter,
            // Keep the full successor location for cross-key/store checkpoint recovery.
            postSessionFile: params.sessionTarget
                ? formatSqliteSessionFileMarker(params.sessionTarget)
                : params.sessionFile,
            postLeafId: checkpointPosition.leafId,
            postEntryId: checkpointPosition.entryId,
            createdAt: params.createdAt,
        });
        return stored !== null;
    }
    catch (err) {
        log.warn("failed to persist compaction checkpoint", {
            errorMessage: formatErrorMessage(err),
        });
        return false;
    }
}
