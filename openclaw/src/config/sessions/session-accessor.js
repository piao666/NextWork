/**
 * Stable storage-neutral session and transcript access API.
 *
 * Implementations are split by entry, lifecycle, reset, and transcript ownership.
 * Runtime callers import this barrel instead of storage-specific modules.
 */
export * from "./session-history.js";
export { listSessionPendingInputs, readSessionPendingInput, stageSessionPendingInput, } from "./session-accessor.pending-inputs.js";
export { onSessionIdentityMutation } from "../../sessions/session-lifecycle-events.js";
export { countSessionEntryRowsReadOnly, ensureSessionEntrySync, copySessionOwnedStateForCanonicalRepair, ensureTranscriptGenerationsForCanonicalRepair, hasSessionEntriesByStatusReadOnly, listSessionGenerationIdsForCanonicalRepair, clearPluginOwnedSessionState, listSessionChildEntriesReadOnly, listSessionEntriesCore, listSessionEntriesReadOnly, rehomeSessionDeliveryReferencesForCanonicalRepair, rehomeSessionDeliveryReferencesForCanonicalRepairBatch, listSessionEntryKeysReadOnly, loadExactSessionEntry, loadExactSessionEntryReadOnly, loadSessionEntry, loadSessionEntryReadOnly, openSessionEntryReadView, patchSessionEntryCore, patchSessionEntryTarget, patchSessionEntryWithKey, readSessionUpdatedAtCore, replaceSessionEntry, replaceSessionEntrySync, resolveSessionEntryAccessTarget, resolveSessionEntryCandidateTarget, resolveSessionEntrySelection, updateResolvedSessionEntry, upsertSessionEntryCore, } from "./session-accessor.entry.js";
export { readSessionIdentityEvidenceBatch, } from "./session-accessor.sqlite-entry-availability.js";
export { createSessionEntryWithTranscript, forkSessionEntryFromParentTarget, forkSessionFromParentTranscript, markSessionAbortTarget, recordInboundSessionMeta, resolveSessionAbortTarget, resolveSessionParentForkDecision, updateSessionEntry, updateSessionLastRoute, } from "./session-accessor.entry-mutation.js";
export { recoverSessionEntryFromRestartTombstone, } from "./session-accessor.sqlite-recovery.js";
export { assignSessionOwner } from "./session-accessor.sqlite-owner.js";
export { MAX_SESSION_PARTICIPANTS, recordSessionParticipant, } from "./session-accessor.sqlite-participants.js";
export { listSessionParticipantsReadOnly, } from "./session-accessor.sqlite-participant-projection.js";
export { listCanonicalSessionRepairFacts, loadCanonicalSessionRepairEntries, scanDoctorSessionEntriesStrict, scanDoctorSessionEntriesTolerant, } from "./session-accessor.sqlite-canonical-inventory.js";
export { iterateDoctorSessionKeyBatches, rewriteDoctorSessionEntries, } from "./session-accessor.sqlite-doctor-rewrite.js";
export { applySessionEntryLifecycleMutation, applySessionEntryReplacements, applySessionPatchProjection, applySessionPatchProjections, applySessionStoreProjection, branchSessionFromCompactionCheckpoint, cleanupPluginHostSessionStore, cleanupSessionLifecycleArtifactsCore, deleteSessionEntryLifecycle, preserveTemporarySessionMapping, purgeDeletedAgentSessionEntries, resetSessionEntryLifecycle, restoreSessionFromCompactionCheckpoint, rollbackAgentHarnessSessionEntryLifecycle, rollbackPluginOwnedSessionEntryLifecycle, } from "./session-accessor.lifecycle.js";
export { forkSessionAtMessage, listSessionBranches, resolveSessionTranscriptActiveLeafEntryId, rewindSessionToMessage, switchSessionBranch, } from "./session-accessor.sqlite-message-cut.js";
export { commitReplySessionInitialization, loadReplySessionInitializationSnapshot, persistSessionResetLifecycle, SessionInitializationAgentScopeMismatchError, } from "./session-accessor.reset.js";
export { appendTranscriptEvent, appendTranscriptEventSync, appendTranscriptMessage, appendTranscriptMessageSync, findTranscriptEvent, inspectTranscriptEventsSync, loadTranscriptEventRowsAfterSeqSync, loadTranscriptEvents, loadTranscriptEventsSync, loadTranscriptHeaderSync, loadTranscriptTailEventsSync, preflightSessionTranscriptForManualCompact, publishTranscriptUpdate, readLatestTranscriptAssistantText, readTranscriptEventAtSeqSync, readTranscriptRawDelta, readTranscriptStatsSync, replaceTranscriptEvents, replaceTranscriptEventsSync, rewriteTranscriptEventRowsExact, rewriteTranscriptMessageAtAnchor, resolveTranscriptSessionKeyBySessionId, trimSessionTranscriptForManualCompact, withTranscriptWriteLock, withTranscriptWriteTransaction, } from "./session-accessor.transcript.js";
export { appendTranscriptMessages, persistSessionTranscriptTurn, } from "./session-accessor.transcript-turn.js";
export { readClosedTranscriptTurn, } from "./session-accessor.transcript-range.js";
export { readActiveTranscriptEntryAnchor } from "./session-accessor.sqlite-transcript-anchor.js";
export { isSessionTranscriptProjectionUnavailableError, readRecentSessionTranscriptActiveEvents, readSessionTranscriptActiveStats, readSessionTranscriptBoundedMessageTailPage, readRecentSessionTranscriptMessageEvents, readSessionTranscriptActivePathEntryRelation, readSessionTranscriptMessageEventPage, readSessionTranscriptMessageEvents, readSessionTranscriptVisibleMessageDeltaCore, SessionTranscriptProjectionUnavailableError, waitForSessionTranscriptProjection, } from "./session-accessor.sqlite-active-events.js";
export { readSessionTranscriptTitleProbeBatch, } from "./session-accessor.sqlite-title-probes.js";
export { readSessionTranscriptWatermark, readSessionTranscriptWatermarkBatch, } from "./session-accessor.sqlite-transcript-watermark.js";
export { resolveConcreteSessionStorePath, resolveSessionTranscriptDatabasePath, resolveSessionTranscriptReadTarget, resolveSessionTranscriptRuntimeTarget, resolveSessionTranscriptRuntimeTarget as resolveSessionTranscriptRuntimeReadTarget, } from "./session-accessor.transcript-target.js";
