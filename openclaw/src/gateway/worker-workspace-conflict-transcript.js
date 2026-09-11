import { SessionManager } from "../agents/sessions/session-manager.js";
import { getRuntimeConfig } from "../config/config.js";
import { withTranscriptWriteTransaction } from "../config/sessions/session-accessor.js";
import { boundedWorkerError } from "./worker-environments/worker-error.js";
import { formatWorkspaceConflictSummary, projectWorkspaceResultConflict, WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE, WORKSPACE_CONFLICT_TRANSCRIPT_TYPE, WORKSPACE_RECOVERY_FAILURE_TRANSCRIPT_TYPE, } from "./worker-environments/workspace-conflicts.js";
export function createWorkerWorkspaceConflictTranscriptHandlers(loadSessionRuntime) {
    async function withWorkerTranscript(identity, run, missingMessage, strictIdentity = false) {
        const runtime = await loadSessionRuntime();
        const target = runtime.resolveGatewaySessionStoreTargetWithStore({
            cfg: getRuntimeConfig(),
            key: identity.sessionKey,
            agentId: identity.agentId,
            clone: false,
        });
        return await withTranscriptWriteTransaction({
            agentId: target.agentId,
            sessionId: identity.sessionId,
            sessionKey: target.canonicalKey,
            storePath: target.storePath,
        }, (transcriptTarget) => {
            const entry = runtime.resolveCanonicalSessionEntryFromStoreKeys(target.store, target.storeKeys);
            if (entry?.sessionId !== identity.sessionId ||
                (strictIdentity &&
                    (target.canonicalKey !== identity.sessionKey || target.agentId !== identity.agentId))) {
                if (missingMessage) {
                    throw new Error(`${missingMessage} lost session ${identity.sessionId}`);
                }
                return undefined;
            }
            return run(SessionManager.open(transcriptTarget));
        });
    }
    function latestWorkspaceReport(manager, ...customTypes) {
        for (const entry of manager.getBranch().toReversed()) {
            if (entry.type === "custom_message" && customTypes.includes(entry.customType)) {
                return entry;
            }
        }
        return undefined;
    }
    return {
        resolveWorkspaceResultConflict: async (identity) => await withWorkerTranscript(identity, (manager) => {
            const transcriptEntry = latestWorkspaceReport(manager, WORKSPACE_CONFLICT_TRANSCRIPT_TYPE, WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE);
            if (transcriptEntry?.customType !== WORKSPACE_CONFLICT_TRANSCRIPT_TYPE) {
                return undefined;
            }
            const details = transcriptEntry.details;
            if (Array.isArray(details?.paths) &&
                details.paths.length > 0 &&
                details.paths.every((entryPath) => typeof entryPath === "string" && entryPath.length > 0) &&
                typeof details.stagedResultRef === "string" &&
                (details.totalCount === undefined ||
                    (Number.isSafeInteger(details.totalCount) &&
                        details.totalCount >= details.paths.length)) &&
                /^refs\/openclaw\/worker-results\/[A-Za-z0-9-]+$/u.test(details.stagedResultRef)) {
                return projectWorkspaceResultConflict(details.paths, details.stagedResultRef, details.totalCount);
            }
            return undefined;
        }),
        reportWorkspaceResultConflict: async (conflict) => {
            await withWorkerTranscript(conflict, (manager) => {
                const latestConflictEntry = latestWorkspaceReport(manager, WORKSPACE_CONFLICT_TRANSCRIPT_TYPE, WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE);
                if ("cleared" in conflict) {
                    if (latestConflictEntry?.customType !== WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE) {
                        manager.appendCustomMessageEntry(WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE, "A later cloud workspace result superseded the previous conflict.", false);
                    }
                    return;
                }
                const projectedConflict = projectWorkspaceResultConflict(conflict.paths, conflict.stagedResultRef, conflict.totalCount);
                const details = latestConflictEntry?.details;
                const alreadyReported = latestConflictEntry?.customType === WORKSPACE_CONFLICT_TRANSCRIPT_TYPE &&
                    details?.stagedResultRef === projectedConflict.stagedResultRef &&
                    details.totalCount === projectedConflict.totalCount &&
                    Array.isArray(details.paths) &&
                    JSON.stringify(details.paths) === JSON.stringify(projectedConflict.paths);
                if (!alreadyReported) {
                    manager.appendCustomMessageEntry(WORKSPACE_CONFLICT_TRANSCRIPT_TYPE, formatWorkspaceConflictSummary(projectedConflict.paths, projectedConflict.stagedResultRef, projectedConflict.totalCount), true, projectedConflict);
                }
            }, "Recovered cloud workspace conflict");
        },
        reportWorkspaceResultRecoveryFailure: async (recovery) => {
            await withWorkerTranscript(recovery, (manager) => {
                const latestRecovery = latestWorkspaceReport(manager, WORKSPACE_RECOVERY_FAILURE_TRANSCRIPT_TYPE);
                const error = boundedWorkerError(recovery.error, 768);
                const content = `Cloud workspace recovery attempt failed: ${error}. OpenClaw preserved the result and will retry.`;
                if (latestRecovery?.content !== content) {
                    manager.appendCustomMessageEntry(WORKSPACE_RECOVERY_FAILURE_TRANSCRIPT_TYPE, content, true, { error });
                }
            }, "Cloud workspace recovery", true);
        },
    };
}
