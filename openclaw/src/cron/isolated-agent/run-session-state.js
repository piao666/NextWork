/** Mutates and persists isolated cron session state around one run. */
import { isDeepStrictEqual } from "node:util";
import { normalizeOptionalAgentRuntimeId } from "../../agents/agent-runtime-id.js";
import { clearBootstrapSnapshotOnSessionBoundary } from "../../agents/bootstrap-cache.js";
import { resolveSessionAuthProfileOverrideSource } from "../../config/sessions/auth-profile-override-provenance.js";
import { readTranscriptStatsSync } from "../../config/sessions/session-accessor.js";
import { buildSessionCreationStamp, inheritSessionCreationPolicy, } from "../../config/sessions/session-entry-provenance.js";
import { mergeSessionSnapshotChanges } from "../../config/sessions/session-snapshot-merge.js";
import { isCronSessionKey } from "../../sessions/session-key-utils.js";
import { isSessionWorkAdmissionActive } from "../../sessions/session-lifecycle-admission.js";
import { normalizeCronScheduledToolCallerOrigin, normalizeCronScheduledToolPolicy, normalizeCronToolsAllowExecTarget, normalizeCronToolsAllowExecTargetRequirement, stripCronPinnedExecGrant, } from "../scheduled-tool-policy.js";
import { setSessionRuntimeModel } from "./run.runtime.js";
function clearCronContextOwnerState(entry) {
    delete entry.contextTokens;
    delete entry.contextTokensSource;
    delete entry.contextBudgetStatus;
}
export class CronSessionLifecycleClaimError extends Error {
    admissionDisposition = "session-conflict";
    constructor(sessionKey, message = `Session "${sessionKey}" changed while starting work. Retry.`) {
        super(message);
        this.name = "CronSessionLifecycleClaimError";
    }
}
export function resolveCronLifecycleRevisionIdentity(lifecycleRevision) {
    return `cron-lifecycle-revision:${lifecycleRevision}`;
}
function cronTranscriptExists(params) {
    const sessionId = params.entry.sessionId?.trim();
    if (!sessionId) {
        return false;
    }
    try {
        return (readTranscriptStatsSync({
            sessionId,
            sessionKey: params.sessionKey,
            storePath: params.storePath,
        }).eventCount > 0);
    }
    catch {
        return false;
    }
}
function normalizeSessionField(value) {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
}
export function projectCronOwnershipFields(entry) {
    const projected = { ...entry };
    delete projected.label;
    delete projected.pinnedAt;
    delete projected.updatedAt;
    return projected;
}
function toNonResumableCronSessionEntry(entry) {
    const next = { ...entry };
    // If the transcript never materialized, do not persist stale resume handles
    // that would make the next cron run believe a resumable CLI session exists.
    delete next.sessionStartedAt;
    delete next.lastInteractionAt;
    delete next.cliSessionIds;
    delete next.cliSessionBindings;
    delete next.claudeCliSessionId;
    return next;
}
/** Creates the persistence callback that stores cron session metadata after a run. */
export function createPersistCronSessionEntry(params) {
    return async () => {
        const resetBoundaryPending = params.cronSession.resetBoundaryPending !== undefined;
        const liveEntry = params.cronSession.sessionEntry;
        const persistedEntry = isCronSessionKey(params.agentSessionKey) &&
            liveEntry.sessionId &&
            !cronTranscriptExists({
                entry: liveEntry,
                sessionKey: params.agentSessionKey,
                storePath: params.cronSession.storePath,
            })
            ? toNonResumableCronSessionEntry(liveEntry)
            : liveEntry;
        let committedEntry = persistedEntry;
        let mergedLiveEntry = liveEntry;
        const persistPromise = params.persistSessionEntry({
            storePath: params.cronSession.storePath,
            sessionKey: params.agentSessionKey,
            fallbackEntry: persistedEntry,
            ...(resetBoundaryPending ? { resetBoundaryReason: "cron-stale" } : {}),
            update: (currentEntry) => {
                if (!currentEntry) {
                    const creationStamp = buildSessionCreationStamp({
                        via: "cron",
                        actor: params.createdActor ?? { type: "system" },
                        sandbox: params.sandbox,
                    });
                    committedEntry = { ...persistedEntry, ...creationStamp };
                    mergedLiveEntry = { ...liveEntry, ...creationStamp };
                }
                const ownsCurrentRevision = currentEntry?.lifecycleRevision === params.cronSession.lifecycleRevision;
                const currentRevisionActive = Boolean(currentEntry?.lifecycleRevision &&
                    isSessionWorkAdmissionActive(params.cronSession.storePath, [
                        resolveCronLifecycleRevisionIdentity(currentEntry.lifecycleRevision),
                    ]));
                const initialEntryMatchesOwnershipFields = currentEntry !== undefined &&
                    params.cronSession.initialSessionEntry !== undefined &&
                    isDeepStrictEqual(projectCronOwnershipFields(currentEntry), projectCronOwnershipFields(params.cronSession.initialSessionEntry));
                // Same-generation continuation: the row still carries the lifecycle
                // revision this run resolved from, so no competing run has claimed it
                // since. Benign concurrent field writes (delivery, token, status) then
                // merge into the claim instead of aborting it. Exact ownership-field
                // equality alone spuriously rejected these on large, busy stores where
                // such an update lands between resolve and this first persist.
                const initialEntry = params.cronSession.initialSessionEntry;
                const initialLifecycleRevision = initialEntry?.lifecycleRevision;
                const currentContinuesInitialGeneration = currentEntry !== undefined &&
                    initialEntry !== undefined &&
                    initialLifecycleRevision !== undefined &&
                    currentEntry.lifecycleRevision === initialLifecycleRevision &&
                    currentEntry.sessionId === initialEntry.sessionId;
                const canClaimInitialRevision = params.cronSession.initialSessionEntry
                    ? !currentRevisionActive &&
                        (initialEntryMatchesOwnershipFields || currentContinuesInitialGeneration)
                    : currentEntry === undefined;
                // Concurrent persistent runs can resolve the same initial row. Once one
                // revision claims it, older owners must not reclaim it and delete newer state.
                if (!ownsCurrentRevision && !canClaimInitialRevision) {
                    throw new CronSessionLifecycleClaimError(params.agentSessionKey);
                }
                if ((ownsCurrentRevision || canClaimInitialRevision) &&
                    currentEntry &&
                    params.cronSession.initialSessionEntry) {
                    committedEntry = mergeSessionSnapshotChanges({
                        initial: params.cronSession.initialSessionEntry,
                        next: persistedEntry,
                        current: currentEntry,
                    });
                    mergedLiveEntry = mergeSessionSnapshotChanges({
                        initial: params.cronSession.initialSessionEntry,
                        next: liveEntry,
                        current: currentEntry,
                    });
                }
                return committedEntry;
            },
        });
        await persistPromise;
        clearBootstrapSnapshotOnSessionBoundary({
            boundaryAppended: resetBoundaryPending,
            sessionKey: params.agentSessionKey,
        });
        params.cronSession.resetBoundaryPending = undefined;
        // The storage projection may intentionally omit resume identity until its
        // transcript exists. Keep that projection out of the active run object.
        params.cronSession.sessionEntry = mergedLiveEntry;
        params.cronSession.initialSessionEntry = structuredClone(committedEntry);
        params.cronSession.store[params.agentSessionKey] = committedEntry;
    };
}
/** Creates the hidden exact-run session owner used by detached media wakes. */
export function createCronRunContinuationSession(params) {
    const scheduledToolPolicy = params.toolsAllow === undefined
        ? undefined
        : normalizeCronScheduledToolPolicy(params.scheduledToolPolicy);
    const scheduledToolCallerOrigin = normalizeCronScheduledToolCallerOrigin(params.scheduledToolCallerOrigin);
    const toolsAllowExecTarget = params.toolsAllow === undefined
        ? undefined
        : normalizeCronToolsAllowExecTarget(params.toolsAllowExecTarget);
    const toolsAllowExecTargetRequirement = params.toolsAllow === undefined
        ? undefined
        : normalizeCronToolsAllowExecTargetRequirement(params.toolsAllowExecTargetRequirement);
    const storedToolsAllow = stripCronPinnedExecGrant({
        toolsAllow: params.toolsAllow,
        requirement: toolsAllowExecTargetRequirement,
    });
    const continuation = {
        lifecycleRevision: params.cronSession.lifecycleRevision,
        phase: "running",
        ...(storedToolsAllow !== undefined ? { toolsAllow: storedToolsAllow } : {}),
        ...(params.toolsAllowIsDefault === true ? { toolsAllowIsDefault: true } : {}),
        ...(scheduledToolPolicy ? { scheduledToolPolicy } : {}),
        ...(scheduledToolPolicy?.mode === "account" ? { scheduledToolCallerOrigin } : {}),
        ...(toolsAllowExecTarget ? { toolsAllowExecTarget } : {}),
        ...(toolsAllowExecTargetRequirement ? { toolsAllowExecTargetRequirement } : {}),
        ...(params.cliSessionBindingFacts
            ? { cliSessionBindingFacts: { ...params.cliSessionBindingFacts } }
            : {}),
    };
    const owns = (entry) => entry?.cronRunContinuation?.lifecycleRevision === continuation.lifecycleRevision;
    const persist = async (create, phase, basePersisted = false) => {
        const source = structuredClone(params.cronSession.sessionEntry);
        delete source.createdVia;
        delete source.createdActor;
        delete source.createdAt;
        // Node-local lineage must not leak across keys: the base row's generation
        // chain and fork ancestry describe the cron root, not this :run: node.
        delete source.previousSessionId;
        delete source.forkSource;
        let persisted = false;
        let alreadySealed = false;
        await params.persistSessionEntry({
            storePath: params.cronSession.storePath,
            sessionKey: params.runSessionKey,
            fallbackEntry: source,
            update: (current) => {
                if ((current && !owns(current)) || (!current && !create)) {
                    throw new CronSessionLifecycleClaimError(params.runSessionKey);
                }
                // Leaving running transfers ownership to gateway continuation turns.
                // The initial cron owner must never overwrite their newer state.
                if (current && current.cronRunContinuation?.phase !== "running") {
                    alreadySealed = phase === "ready" && current.cronRunContinuation?.phase === "ready";
                    if (alreadySealed) {
                        return current;
                    }
                    throw new CronSessionLifecycleClaimError(params.runSessionKey);
                }
                persisted = true;
                return {
                    ...current,
                    ...source,
                    ...(!current
                        ? buildSessionCreationStamp({
                            via: "cron",
                            ...inheritSessionCreationPolicy(params.cronSession.sessionEntry, params.createdActor ?? { type: "system" }),
                            sandbox: params.cronSession.sessionEntry.sandbox ?? params.sandbox,
                        })
                        : {}),
                    ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}),
                    cronRunContinuation: {
                        ...continuation,
                        phase,
                        ...(phase === "ready" ? { basePersisted } : {}),
                    },
                };
            },
        });
        if (!persisted && !alreadySealed) {
            throw new CronSessionLifecycleClaimError(params.runSessionKey);
        }
    };
    return {
        initialize: async () => await persist(true, "running"),
        sync: async () => await persist(false, "running"),
        setCliExecutionProvider: async (provider) => {
            const normalizedProvider = provider?.trim();
            if (normalizedProvider) {
                continuation.cliExecutionProvider = normalizedProvider;
            }
            else {
                delete continuation.cliExecutionProvider;
            }
            await persist(false, "running");
        },
        seal: async (options) => await persist(false, "ready", options?.basePersisted === true),
    };
}
/** Adopts the session id produced by a run and preserves usage-family lineage. */
export function adoptCronRunSessionMetadata(params) {
    const nextSessionId = normalizeSessionField(params.runMeta?.sessionId);
    if (!nextSessionId) {
        return false;
    }
    let changed = false;
    const previousSessionId = params.entry.sessionId;
    if (nextSessionId && nextSessionId !== previousSessionId) {
        params.entry.sessionId = nextSessionId;
        params.entry.usageFamilyKey = params.entry.usageFamilyKey ?? params.sessionKey;
        params.entry.usageFamilySessionIds = Array.from(new Set([
            ...(params.entry.usageFamilySessionIds ?? []),
            ...(previousSessionId ? [previousSessionId] : []),
            nextSessionId,
        ]));
        changed = true;
    }
    return changed;
}
/** Persists a changed skills snapshot onto the cron session entry outside fast tests. */
export async function persistCronSkillsSnapshotIfChanged(params) {
    if (params.isFastTestEnv ||
        params.skillsSnapshot === params.cronSession.sessionEntry.skillsSnapshot) {
        return;
    }
    params.cronSession.sessionEntry = {
        ...params.cronSession.sessionEntry,
        updatedAt: params.nowMs,
        skillsSnapshot: params.skillsSnapshot,
    };
    await params.persistSessionEntry();
}
/**
 * Updates the cron selection and drops facts produced by the previous model.
 * Keeping those facts after the owner tuple changes lets a later run relabel stale telemetry.
 */
export function setCronSessionRuntimeModel(params) {
    const provider = params.provider.trim();
    const model = params.model.trim();
    if (!provider || !model) {
        return false;
    }
    const selectionChanged = params.entry.modelProvider?.trim() !== provider || params.entry.model?.trim() !== model;
    if (selectionChanged) {
        clearCronContextOwnerState(params.entry);
    }
    setSessionRuntimeModel(params.entry, { provider, model });
    return selectionChanged;
}
/** Updates the producing harness and drops context facts owned by the previous runtime. */
export function setCronSessionAgentHarnessId(params) {
    const previousRuntime = normalizeOptionalAgentRuntimeId(params.entry.agentHarnessId);
    const nextRuntime = normalizeOptionalAgentRuntimeId(params.agentHarnessId);
    if (previousRuntime !== nextRuntime) {
        clearCronContextOwnerState(params.entry);
    }
    params.entry.agentHarnessId = params.agentHarnessId;
    return previousRuntime !== nextRuntime;
}
/** Records the selected provider/model before a cron run starts. */
export function markCronSessionPreRun(params) {
    setCronSessionRuntimeModel(params);
    params.entry.systemSent = true;
}
/** Syncs live model/auth-profile changes from a running cron session back to storage. */
export function syncCronSessionLiveSelection(params) {
    const previousRuntime = normalizeOptionalAgentRuntimeId(params.entry.agentRuntimeOverride);
    const nextRuntime = normalizeOptionalAgentRuntimeId(params.liveSelection.agentRuntimeOverride);
    setCronSessionRuntimeModel({
        entry: params.entry,
        provider: params.liveSelection.provider,
        model: params.liveSelection.model,
    });
    if (previousRuntime !== nextRuntime) {
        clearCronContextOwnerState(params.entry);
    }
    if (params.liveSelection.agentRuntimeOverride) {
        params.entry.agentRuntimeOverride = params.liveSelection.agentRuntimeOverride;
    }
    else {
        delete params.entry.agentRuntimeOverride;
    }
    if (params.liveSelection.authProfileId) {
        const source = params.liveSelection.authProfileIdSource ??
            (params.entry.authProfileOverride?.trim() === params.liveSelection.authProfileId.trim()
                ? resolveSessionAuthProfileOverrideSource(params.entry)
                : "user");
        params.entry.authProfileOverride = params.liveSelection.authProfileId;
        params.entry.authProfileOverrideSource = source;
        if (source === "auto") {
            // Auto pins track their compaction generation; manual pins do not.
            params.entry.authProfileOverrideCompactionCount = params.entry.compactionCount ?? 0;
        }
        else {
            delete params.entry.authProfileOverrideCompactionCount;
        }
        return;
    }
    delete params.entry.authProfileOverride;
    delete params.entry.authProfileOverrideSource;
    delete params.entry.authProfileOverrideCompactionCount;
}
