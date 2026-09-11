// User turn transcript helpers extract user-turn text from session transcripts.
import { randomUUID } from "node:crypto";
import { persistSessionTranscriptTurn, stageSessionPendingInput, publishTranscriptUpdate, readActiveTranscriptEntryAnchor, rewriteTranscriptMessageAtAnchor, } from "../config/sessions/session-accessor.js";
import { waitForSessionTranscriptProjection } from "../config/sessions/session-transcript-reconcile.js";
import { resolveUserTurnTranscriptAdmission } from "./user-turn-transcript-admission.js";
import { buildLateResolvedMediaMessage, isUserMessage, resolvePersistedUserTurnMessage, } from "./user-turn-transcript.message.js";
import { normalizePersistedSteerTargetRunId, preparePersistedUserTurnMessageForTranscriptWrite, restorePreparedUserTurnOperationalMetaForRuntime, rewritePersistedSteerTargetRunId, } from "./user-turn-transcript.metadata.js";
export { buildLateMediaAttachedProjection, buildPersistedUserTurnMediaInputsFromFields, buildPersistedUserTurnMessage, mergePreparedUserTurnMessageForRuntime, resolvePersistedUserTurnText, } from "./user-turn-transcript.message.js";
export { preparePersistedUserTurnMessageForTranscriptWrite, restorePreparedUserTurnOperationalMetaForRuntime, };
export function buildRunUserTurnIdempotencyKey(runId) {
    return `${runId}:user`;
}
// Store-backed persistence resolves the current session transcript file lazily
// so callers can pass a session entry/store without knowing the final path.
async function persistUserTurnTranscript(params) {
    const message = resolvePersistedUserTurnMessage(params);
    if (!message) {
        return undefined;
    }
    const turn = await persistSessionTranscriptTurn({
        sessionId: params.sessionId,
        sessionKey: params.sessionKey,
        sessionEntry: params.sessionEntry,
        ...(params.sessionStore ? { sessionStore: params.sessionStore } : {}),
        ...(params.storePath ? { storePath: params.storePath } : {}),
        agentId: params.agentId,
        ...(params.threadId !== undefined ? { threadId: params.threadId } : {}),
    }, {
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.config
            ? { config: params.config }
            : {}),
        ...(params.expectedSessionId ? { expectedSessionId: params.expectedSessionId } : {}),
        ...(params.initialSessionEntry ? { initialSessionEntry: params.initialSessionEntry } : {}),
        ...(params.expectedSessionState ? { expectedSessionState: params.expectedSessionState } : {}),
        ...(params.sessionLifecyclePatch
            ? { sessionLifecyclePatch: params.sessionLifecyclePatch }
            : {}),
        ...(params.sessionTurnMutation ? { sessionTurnMutation: params.sessionTurnMutation } : {}),
        updateMode: params.updateMode ?? "inline",
        messages: [
            {
                message,
                idempotencyLookup: "scan",
                prepareMessageAfterIdempotencyCheck: (candidate) => preparePersistedUserTurnMessageForTranscriptWrite(candidate, params),
            },
        ],
    });
    let appended = turn.messages[0];
    if (appended && !appended.anchor && appended.message.role === "user") {
        await waitForSessionTranscriptProjection(params);
        const anchor = readActiveTranscriptEntryAnchor({ ...params, entryId: appended.messageId });
        appended = anchor ? { ...appended, anchor } : appended;
    }
    if (!appended?.anchor || appended.message.role !== "user") {
        return undefined;
    }
    return {
        ...appended,
        admission: {
            ...appended.anchor,
            logicalTurnId: params.logicalTurnId ?? randomUUID(),
            role: "user",
        },
        sessionEntry: turn.sessionEntry,
        ...(turn.sessionTurnMutationResult
            ? { sessionTurnMutationResult: turn.sessionTurnMutationResult }
            : {}),
        sessionFile: params.sessionKey,
    };
}
async function resolveUserTurnTranscriptTarget(target) {
    return typeof target === "function" ? await target() : target;
}
async function confirmPersistedSteerTargetRunId(params) {
    const rewritten = await rewriteTranscriptMessageAtAnchor(params.admission, (message) => {
        if (!isUserMessage(message)) {
            return undefined;
        }
        const currentTarget = normalizePersistedSteerTargetRunId(message["__openclaw"]?.steerTargetRunId);
        return currentTarget === params.targetRunId
            ? undefined
            : rewritePersistedSteerTargetRunId(message, params.targetRunId);
    });
    if (!rewritten) {
        return undefined;
    }
    const admission = { ...params.admission, generation: rewritten.generation };
    await publishTranscriptUpdate(admission, {
        message: rewritten.message,
        messageId: admission.entryId,
        messageSeq: admission.activeMessagePosition + 1,
    });
    return { admission, message: rewritten.message };
}
export function createUserTurnTranscriptRecorder(params) {
    const logicalTurnId = randomUUID();
    let message = resolvePersistedUserTurnMessage(params);
    let blocked = false;
    let persisted = false;
    let runtimePersisted = false;
    let persistedResult;
    let admissionReceipt;
    let admittedMessage;
    let runtimePersistencePromise;
    let selfPersistencePromise;
    let resolvedMessagePromise;
    let persistedMessageNotified = false;
    let runtimePersistedMessage;
    let sentToProvider = false;
    let admissionHandler;
    let resolvedBeforeProvider = false;
    let replacementText;
    let confirmedSteerTargetRunId;
    let pendingInput;
    let staging;
    const applyReplacementText = (candidate) => {
        if (!candidate || replacementText === undefined) {
            return candidate;
        }
        return { ...candidate, content: replacementText };
    };
    const applyMessageOverrides = (candidate) => rewritePersistedSteerTargetRunId(applyReplacementText(candidate), confirmedSteerTargetRunId);
    const handlePersistenceError = (error) => {
        if (params.onPersistenceError) {
            params.onPersistenceError(error);
            return;
        }
        void import("../globals.js")
            .then(({ logVerbose }) => {
            logVerbose(`failed to persist ${params.errorContext ?? "user turn transcript"}: ${String(error)}`);
        })
            .catch(() => undefined);
    };
    const resolveMessageForPersistence = async () => {
        if (params.message || !params.resolveInput) {
            return applyMessageOverrides(message);
        }
        if (!resolvedMessagePromise) {
            resolvedMessagePromise = (async () => {
                try {
                    const resolvedInput = await params.resolveInput?.();
                    const resolvedMessage = resolvePersistedUserTurnMessage({
                        message: params.message,
                        input: resolvedInput ?? params.input,
                    }) ?? message;
                    resolvedBeforeProvider = !sentToProvider;
                    return applyMessageOverrides(resolvedMessage);
                }
                catch (error) {
                    handlePersistenceError(error);
                    return applyMessageOverrides(message);
                }
            })();
        }
        return await resolvedMessagePromise;
    };
    const notifyMessagePersisted = (persistedMessage) => {
        const notificationMessage = persistedMessage ?? persistedResult?.message ?? message;
        if (!notificationMessage || persistedMessageNotified || !params.onMessagePersisted) {
            return;
        }
        persistedMessageNotified = true;
        try {
            void Promise.resolve(params.onMessagePersisted(notificationMessage)).catch(handlePersistenceError);
        }
        catch (error) {
            handlePersistenceError(error);
        }
    };
    const recordAdmission = (receipt, persistedMessage) => {
        if (admissionReceipt) {
            return;
        }
        admissionReceipt = resolveUserTurnTranscriptAdmission({ logicalTurnId, receipt });
        admittedMessage = persistedMessage;
        admissionHandler?.(admissionReceipt);
    };
    const waitForRuntimePersistence = async () => {
        if (!runtimePersistencePromise) {
            return;
        }
        try {
            await runtimePersistencePromise;
        }
        catch (error) {
            handlePersistenceError(error);
        }
    };
    const persistPrepared = async (options) => {
        if (options.skipWhenBlocked && blocked) {
            return undefined;
        }
        if (!options.message && !message && !params.resolveInput) {
            return undefined;
        }
        if (options.waitForRuntime) {
            await waitForRuntimePersistence();
        }
        if (selfPersistencePromise) {
            const existingPromise = selfPersistencePromise;
            const existingResult = await existingPromise;
            if (existingResult || !options.retryIfUnpersisted) {
                return existingResult;
            }
            // A guarded store write can lose a session-generation race without appending.
            // Explicit retry callers may re-resolve the target, but concurrent ownership stays shared.
            if (selfPersistencePromise !== existingPromise) {
                return await selfPersistencePromise;
            }
            selfPersistencePromise = undefined;
        }
        const persistencePromise = (async () => {
            const resolvedMessage = options.message ?? (await resolveMessageForPersistence());
            if (!resolvedMessage) {
                return undefined;
            }
            const target = await resolveUserTurnTranscriptTarget(options.target ?? params.target);
            if (!target) {
                return undefined;
            }
            const resolvedTarget = options.cwd ? { ...target, cwd: options.cwd } : target;
            const updateMode = options.updateMode ?? params.updateMode ?? "inline";
            const persistMessage = async (candidate, candidateUpdateMode) => await persistUserTurnTranscript({
                ...resolvedTarget,
                logicalTurnId,
                message: candidate,
                ...(params.sessionTurnMutation
                    ? { sessionTurnMutation: params.sessionTurnMutation }
                    : {}),
                ...(options.expectedSessionId ? { expectedSessionId: options.expectedSessionId } : {}),
                ...((options.sessionLifecyclePatch ?? params.sessionLifecyclePatch)
                    ? {
                        sessionLifecyclePatch: options.sessionLifecyclePatch ?? params.sessionLifecyclePatch,
                    }
                    : {}),
                ...((options.expectedSessionState ?? params.expectedSessionState)
                    ? {
                        expectedSessionState: options.expectedSessionState ?? params.expectedSessionState,
                    }
                    : {}),
                updateMode: candidateUpdateMode,
                ...(params.beforeMessageWrite ? { beforeMessageWrite: params.beforeMessageWrite } : {}),
            });
            const lateMediaMessage = sentToProvider && !resolvedBeforeProvider
                ? buildLateResolvedMediaMessage({
                    admittedMessage: runtimePersistedMessage ?? message,
                    resolvedMessage,
                })
                : undefined;
            if (lateMediaMessage) {
                // The admitted bytes already crossed the LLM boundary. Persisting media as a
                // second turn preserves that prefix; inline replacement would thrash cache tail (#99495).
                if (!runtimePersisted && !persisted && message) {
                    const admittedResult = await persistMessage(message, updateMode);
                    if (admittedResult) {
                        persisted = true;
                        persistedResult = admittedResult;
                        recordAdmission(admittedResult.admission, admittedResult.message);
                        notifyMessagePersisted(admittedResult.message);
                    }
                }
                const appendedMedia = await persistMessage(lateMediaMessage, "none");
                if (appendedMedia) {
                    persisted = true;
                    persistedResult = appendedMedia;
                }
                return appendedMedia;
            }
            if (runtimePersisted) {
                return undefined;
            }
            if (persisted) {
                return persistedResult;
            }
            const result = await persistMessage(resolvedMessage, updateMode);
            if (result) {
                persisted = true;
                persistedResult = result;
                recordAdmission(result.admission, result.message);
                notifyMessagePersisted(result.message);
            }
            return result;
        })();
        selfPersistencePromise = persistencePromise;
        try {
            const result = await persistencePromise;
            if (!result && options.retryIfUnpersisted && selfPersistencePromise === persistencePromise) {
                selfPersistencePromise = undefined;
            }
            return result;
        }
        catch (error) {
            handlePersistenceError(error);
            throw error;
        }
    };
    return {
        get message() {
            return message;
        },
        resolveMessage: resolveMessageForPersistence,
        stageApproved: (options) => {
            staging ??= (async () => {
                const candidate = await resolveMessageForPersistence();
                const target = await resolveUserTurnTranscriptTarget(params.target);
                if (!candidate || !target || persisted || runtimePersisted) {
                    return false;
                }
                pendingInput = await stageSessionPendingInput(target, {
                    ...options,
                    message: candidate,
                    config: target.config,
                    prepareMessageAfterIdempotencyCheck: (next) => preparePersistedUserTurnMessageForTranscriptWrite(next, {
                        ...target,
                        beforeMessageWrite: params.beforeMessageWrite ?? target.beforeMessageWrite,
                    }),
                });
                if (!pendingInput) {
                    return false;
                }
                message = pendingInput.message;
                resolvedMessagePromise = Promise.resolve(message);
                return true;
            })();
            return staging;
        },
        withPendingInput: (run) => (pendingInput ? pendingInput.run(run) : run()),
        finishPendingInput: (disposition) => pendingInput?.finish(disposition),
        replaceTextBeforePersistence: (text) => {
            if (pendingInput || persisted || runtimePersisted || sentToProvider) {
                return;
            }
            replacementText = text;
            message = applyMessageOverrides(message);
            resolvedMessagePromise = undefined;
        },
        confirmSteerTargetRunIdForPersistence: async (targetRunId) => {
            const normalizedTargetRunId = normalizePersistedSteerTargetRunId(targetRunId);
            if (!normalizedTargetRunId || confirmedSteerTargetRunId === normalizedTargetRunId) {
                return;
            }
            confirmedSteerTargetRunId = normalizedTargetRunId;
            message = applyMessageOverrides(message);
            resolvedMessagePromise = undefined;
            const pendingSelfPersistence = selfPersistencePromise;
            await waitForRuntimePersistence();
            await pendingSelfPersistence?.catch(() => undefined);
            if (!admissionReceipt) {
                return;
            }
            try {
                const confirmed = await confirmPersistedSteerTargetRunId({
                    admission: admissionReceipt,
                    targetRunId: normalizedTargetRunId,
                });
                if (!confirmed) {
                    return;
                }
                admissionReceipt = confirmed.admission;
                admittedMessage = confirmed.message;
                runtimePersistedMessage = confirmed.message;
                if (persistedResult) {
                    persistedResult = {
                        ...persistedResult,
                        admission: confirmed.admission,
                        message: confirmed.message,
                    };
                }
            }
            catch (error) {
                handlePersistenceError(error);
            }
        },
        getPersistedMessage: () => admittedMessage ?? runtimePersistedMessage ?? persistedResult?.message,
        getAdmissionReceipt: () => admissionReceipt,
        setAdmissionHandler: (handler) => (admissionHandler = handler),
        markSentToProvider: () => {
            sentToProvider = true;
        },
        markRuntimePersistencePending: (pending) => {
            runtimePersistencePromise = pending;
        },
        markRuntimePersisted: (persistedMessage, receipt) => {
            runtimePersistedMessage = persistedMessage;
            runtimePersisted = true;
            if (persistedMessage && receipt) {
                recordAdmission(receipt, persistedMessage);
            }
            if (persistedMessage && persistedResult) {
                persistedResult = {
                    ...persistedResult,
                    message: persistedMessage,
                };
            }
            notifyMessagePersisted(persistedMessage);
        },
        markBlocked: () => {
            blocked = true;
        },
        hasPersisted: () => persisted || runtimePersisted,
        isBlocked: () => blocked,
        hasRuntimePersistencePending: () => runtimePersistencePromise !== undefined,
        waitForRuntimePersistence,
        persistApproved: async (options) => await persistPrepared({
            waitForRuntime: false,
            skipWhenBlocked: true,
            target: options?.target,
            updateMode: options?.updateMode,
            cwd: options?.cwd,
            expectedSessionId: options?.expectedSessionId,
            expectedSessionState: options?.expectedSessionState,
            sessionLifecyclePatch: options?.sessionLifecyclePatch,
            retryIfUnpersisted: options?.retryIfUnpersisted,
        }),
        persistBlocked: async (blockedMessage, options) => {
            blocked = true;
            return await persistPrepared({
                waitForRuntime: false,
                skipWhenBlocked: false,
                message: blockedMessage,
                target: options?.target,
                updateMode: options?.updateMode,
                cwd: options?.cwd,
            });
        },
        persistFallback: async (options) => await persistPrepared({
            waitForRuntime: true,
            skipWhenBlocked: true,
            target: options?.target,
            updateMode: options?.updateMode,
            cwd: options?.cwd,
        }),
    };
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.userTurnTranscriptTestApi")] = {
        persistUserTurnTranscript,
    };
}
