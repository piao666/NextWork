/** Stores plugin host-hook run context, scheduler jobs, and pending event cleanup state. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { withPluginHostCleanupTimeout } from "./host-hook-cleanup-timeout.js";
import { isPluginJsonValue, } from "./host-hooks.js";
const PLUGIN_HOST_RUNTIME_STATE_KEY = Symbol.for("openclaw.pluginHostRuntimeState");
const TRACKED_RUN_IDS_MAX = 512;
const PLUGIN_TERMINAL_EVENT_CLEANUP_WAIT_MS = 5000;
const log = createSubsystemLogger("plugins/host-hooks");
function getPluginHostRuntimeState() {
    return resolveGlobalSingleton(PLUGIN_HOST_RUNTIME_STATE_KEY, () => ({
        runContextByRunId: new Map(),
        schedulerJobsByPlugin: new Map(),
        nextSchedulerJobGeneration: 1,
        pendingAgentEventHandlersByRunId: new Map(),
        closedRunIds: new Set(),
        terminalEventCleanupExpiredRunIds: new Set(),
    }));
}
function normalizeNamespace(value) {
    return (value ?? "").trim();
}
function copyJsonValue(value) {
    return structuredClone(value);
}
function rememberBoundedRunId(runIds, runId) {
    runIds.delete(runId);
    runIds.add(runId);
    while (runIds.size > TRACKED_RUN_IDS_MAX) {
        const oldest = runIds.values().next().value;
        if (oldest === undefined) {
            break;
        }
        runIds.delete(oldest);
    }
}
function markPluginRunClosed(runId) {
    rememberBoundedRunId(getPluginHostRuntimeState().closedRunIds, runId);
}
function isPluginRunClosed(runId) {
    return getPluginHostRuntimeState().closedRunIds.has(runId);
}
function markTerminalEventCleanupExpired(runId) {
    rememberBoundedRunId(getPluginHostRuntimeState().terminalEventCleanupExpiredRunIds, runId);
}
function isTerminalEventCleanupExpired(runId) {
    return getPluginHostRuntimeState().terminalEventCleanupExpiredRunIds.has(runId);
}
function trackAgentEventHandler(runId, pending) {
    const state = getPluginHostRuntimeState();
    const handlers = state.pendingAgentEventHandlersByRunId.get(runId) ?? new Set();
    handlers.add(pending);
    state.pendingAgentEventHandlersByRunId.set(runId, handlers);
    void pending.finally(() => {
        handlers.delete(pending);
        if (handlers.size === 0 &&
            getPluginHostRuntimeState().pendingAgentEventHandlersByRunId.get(runId) === handlers) {
            state.pendingAgentEventHandlersByRunId.delete(runId);
        }
    });
}
async function waitForLiveTerminalEventHandlers(runId) {
    for (;;) {
        const pendingHandlers = getPluginHostRuntimeState().pendingAgentEventHandlersByRunId.get(runId);
        if (!pendingHandlers || pendingHandlers.size === 0) {
            return "settled";
        }
        await Promise.allSettled(pendingHandlers);
    }
}
function waitForTerminalEventHandlers(params) {
    const { runId } = params;
    let timeout;
    const settled = waitForLiveTerminalEventHandlers(runId);
    // Promise.race bounds the host wait; JavaScript cannot cancel the plugin
    // promises themselves, so timeout also marks the run expired to block late
    // run-context resurrection by handlers that eventually settle.
    const timedOut = new Promise((resolve) => {
        timeout = setTimeout(() => {
            markTerminalEventCleanupExpired(runId);
            getPluginHostRuntimeState().pendingAgentEventHandlersByRunId.delete(runId);
            log.warn(`plugin terminal agent event subscriptions still running after ${PLUGIN_TERMINAL_EVENT_CLEANUP_WAIT_MS}ms; clearing run context without waiting for them to settle`);
            resolve("timeout");
        }, PLUGIN_TERMINAL_EVENT_CLEANUP_WAIT_MS);
    });
    if (timeout) {
        timeout.unref?.();
    }
    return Promise.race([settled, timedOut]).then(() => {
        if (timeout) {
            clearTimeout(timeout);
            timeout = undefined;
        }
    });
}
function getPluginRunContextNamespaces(params) {
    const state = getPluginHostRuntimeState();
    let byPlugin = state.runContextByRunId.get(params.runId);
    if (!byPlugin && params.create) {
        byPlugin = new Map();
        state.runContextByRunId.set(params.runId, byPlugin);
    }
    if (!byPlugin) {
        return undefined;
    }
    let namespaces = byPlugin.get(params.pluginId);
    if (!namespaces && params.create) {
        namespaces = new Map();
        byPlugin.set(params.pluginId, namespaces);
    }
    return namespaces;
}
/** Stores JSON-compatible plugin run context for one run/plugin/namespace tuple. */
export function setPluginRunContext(params) {
    const runId = normalizeOptionalString(params.patch.runId);
    const namespace = normalizeNamespace(params.patch.namespace);
    if (!runId || !namespace) {
        return false;
    }
    if (!params.allowClosedRun && isPluginRunClosed(runId)) {
        return false;
    }
    // Only an explicit `unset: true` deletes the run-context entry — silently
    // treating an accidentally-omitted `value` as a clear is surprising and
    // diverges from the stricter `sessions.pluginPatch` semantics.
    if (params.patch.unset === true) {
        clearPluginRunContext({
            pluginId: params.pluginId,
            runId,
            namespace,
        });
        return true;
    }
    if (params.patch.value === undefined) {
        return false;
    }
    if (!isPluginJsonValue(params.patch.value)) {
        return false;
    }
    const namespaces = getPluginRunContextNamespaces({
        runId,
        pluginId: params.pluginId,
        create: true,
    });
    namespaces?.set(namespace, copyJsonValue(params.patch.value));
    return true;
}
/** Reads previously stored plugin run context for one run/plugin/namespace tuple. */
export function getPluginRunContext(params) {
    const runId = normalizeOptionalString(params.get.runId);
    const namespace = normalizeNamespace(params.get.namespace);
    if (!runId || !namespace) {
        return undefined;
    }
    const value = getPluginRunContextNamespaces({
        runId,
        pluginId: params.pluginId,
    })?.get(namespace);
    return value === undefined ? undefined : copyJsonValue(value);
}
export function clearPluginRunContext(params) {
    // Normalize namespace through the same trim() used by set/get so callers that
    // pass whitespace or differently-formatted strings hit the same Map keys and
    // don't leave orphan entries behind.
    const normalizedNamespace = params.namespace !== undefined ? normalizeNamespace(params.namespace) : undefined;
    // An empty-after-trim namespace is treated as "no namespace filter" rather
    // than as a literal-empty-string deletion: that matches the set/get rule that
    // empty namespaces are not addressable, and it avoids silently no-op-ing the
    // delete (which would otherwise look like a successful clear).
    const namespaceFilter = normalizedNamespace !== undefined && normalizedNamespace !== ""
        ? normalizedNamespace
        : undefined;
    const state = getPluginHostRuntimeState();
    const runIds = params.runId ? [params.runId] : [...state.runContextByRunId.keys()];
    for (const runId of runIds) {
        const byPlugin = state.runContextByRunId.get(runId);
        if (!byPlugin) {
            continue;
        }
        const pluginIds = params.pluginId ? [params.pluginId] : [...byPlugin.keys()];
        for (const pluginId of pluginIds) {
            const namespaces = byPlugin.get(pluginId);
            if (!namespaces) {
                continue;
            }
            if (namespaceFilter !== undefined) {
                namespaces.delete(namespaceFilter);
            }
            else {
                namespaces.clear();
            }
            if (namespaces.size === 0) {
                byPlugin.delete(pluginId);
            }
        }
        if (byPlugin.size === 0) {
            state.runContextByRunId.delete(runId);
        }
    }
    if (params.runId && !params.pluginId && namespaceFilter === undefined) {
        state.pendingAgentEventHandlersByRunId.delete(params.runId);
    }
}
function isTerminalAgentRunEvent(event) {
    const phase = event.data?.phase;
    return event.stream === "lifecycle" && (phase === "end" || phase === "error");
}
function logAgentEventSubscriptionFailure(params) {
    log.warn(`plugin agent event subscription failed: plugin=${params.pluginId} subscription=${params.subscriptionId} error=${String(params.error)}`);
}
export function dispatchPluginAgentEventSubscriptions(params) {
    const subscriptions = params.registry?.agentEventSubscriptions ?? [];
    const pendingHandlers = [];
    const isTerminalEvent = isTerminalAgentRunEvent(params.event);
    for (const registration of subscriptions) {
        const streams = registration.subscription.streams;
        if (streams && streams.length > 0 && !streams.includes(params.event.stream)) {
            continue;
        }
        const pluginId = registration.pluginId;
        const runId = params.event.runId;
        let handlerActive = true;
        const ctx = {
            getRunContext: ((namespace) => params.isLive()
                ? getPluginRunContext({
                    pluginId,
                    get: { runId, namespace },
                })
                : undefined),
            setRunContext: (namespace, value) => {
                if (!params.isLive()) {
                    return;
                }
                setPluginRunContext({
                    pluginId,
                    patch: { runId, namespace, value },
                    allowClosedRun: isTerminalEvent && handlerActive && !isTerminalEventCleanupExpired(runId),
                });
            },
            clearRunContext: (namespace) => {
                if (!params.isLive()) {
                    return;
                }
                clearPluginRunContext({ pluginId, runId, namespace });
            },
        };
        try {
            const pending = Promise.resolve(registration.subscription.handle(structuredClone(params.event), ctx))
                .catch((error) => {
                logAgentEventSubscriptionFailure({
                    pluginId,
                    subscriptionId: registration.subscription.id,
                    error,
                });
            })
                .finally(() => {
                handlerActive = false;
            });
            trackAgentEventHandler(runId, pending);
            pendingHandlers.push(pending);
        }
        catch (error) {
            handlerActive = false;
            logAgentEventSubscriptionFailure({
                pluginId,
                subscriptionId: registration.subscription.id,
                error,
            });
        }
    }
    if (isTerminalEvent) {
        markPluginRunClosed(params.event.runId);
        void waitForTerminalEventHandlers({
            runId: params.event.runId,
        }).then(() => {
            clearPluginRunContext({ runId: params.event.runId });
        });
    }
}
export function registerPluginSessionSchedulerJob(params) {
    const id = normalizeOptionalString(params.job.id);
    const sessionKey = normalizeOptionalString(params.job.sessionKey);
    const kind = normalizeOptionalString(params.job.kind);
    if (!id || !sessionKey || !kind) {
        return undefined;
    }
    const state = getPluginHostRuntimeState();
    const jobs = state.schedulerJobsByPlugin.get(params.pluginId) ?? new Map();
    const generation = state.nextSchedulerJobGeneration++;
    jobs.set(id, {
        pluginId: params.pluginId,
        pluginName: params.pluginName,
        job: { ...params.job, id, sessionKey, kind },
        generation,
        ...(params.ownerRegistry ? { ownerRegistry: params.ownerRegistry } : {}),
    });
    state.schedulerJobsByPlugin.set(params.pluginId, jobs);
    return { id, pluginId: params.pluginId, sessionKey, kind };
}
export function deletePluginSessionSchedulerJob(params) {
    const state = getPluginHostRuntimeState();
    const jobs = state.schedulerJobsByPlugin.get(params.pluginId);
    const record = jobs?.get(params.jobId);
    if (!jobs || !record) {
        return;
    }
    if (params.sessionKey && record.job.sessionKey !== params.sessionKey) {
        return;
    }
    if (params.expectedGeneration !== undefined && record.generation !== params.expectedGeneration) {
        return;
    }
    jobs.delete(params.jobId);
    if (jobs.size === 0) {
        state.schedulerJobsByPlugin.delete(params.pluginId);
    }
}
function hasPluginSessionSchedulerJob(params) {
    const state = getPluginHostRuntimeState();
    const record = state.schedulerJobsByPlugin.get(params.pluginId)?.get(params.jobId);
    if (!record) {
        return false;
    }
    if (params.sessionKey && record.job.sessionKey !== params.sessionKey) {
        return false;
    }
    return params.generation === undefined || record.generation === params.generation;
}
export function getPluginSessionSchedulerJobGeneration(params) {
    const state = getPluginHostRuntimeState();
    const record = state.schedulerJobsByPlugin.get(params.pluginId)?.get(params.jobId);
    if (!record) {
        return undefined;
    }
    if (params.sessionKey && record.job.sessionKey !== params.sessionKey) {
        return undefined;
    }
    return record.generation;
}
export function makePluginSessionSchedulerJobKey(pluginId, jobId) {
    return JSON.stringify([pluginId, jobId]);
}
export async function cleanupPluginSessionSchedulerJobs(params) {
    const state = getPluginHostRuntimeState();
    const failures = [];
    const shouldCleanup = params.shouldCleanup ?? (() => true);
    if (!shouldCleanup()) {
        return failures;
    }
    const registryRecordKeys = new Set();
    const schedulerJobKey = (pluginId, jobId, sessionKey) => `${pluginId}\0${jobId}\0${sessionKey}`;
    if (params.records) {
        for (const record of params.records) {
            if (!shouldCleanup()) {
                return failures;
            }
            if (params.pluginId && record.pluginId !== params.pluginId) {
                continue;
            }
            const jobId = normalizeOptionalString(record.job.id);
            const sessionKey = normalizeOptionalString(record.job.sessionKey);
            if (!jobId || !sessionKey) {
                continue;
            }
            if (params.sessionKey && sessionKey !== params.sessionKey) {
                continue;
            }
            registryRecordKeys.add(schedulerJobKey(record.pluginId, jobId, sessionKey));
            const liveGeneration = getPluginSessionSchedulerJobGeneration({
                pluginId: record.pluginId,
                jobId,
                sessionKey,
            });
            if (record.generation !== undefined && liveGeneration === undefined) {
                continue;
            }
            if (record.generation === undefined &&
                !hasPluginSessionSchedulerJob({
                    pluginId: record.pluginId,
                    jobId,
                    sessionKey,
                })) {
                continue;
            }
            const preserveJob = params.preserveJobIds?.has(jobId) ?? false;
            if (preserveJob) {
                // preserveJobIds means "do not run cleanup at all" — even across
                // generation mismatches. The generation-matched deletion below would
                // otherwise still call the OLD cleanup callback, which can remove
                // external scheduled jobs (e.g. cron.remove) and break the live
                // newer-generation registration that took over this jobId.
                continue;
            }
            // A newer generation may already own this id. The old cleanup callback can
            // still release plugin-owned resources, while deletion below is generation
            // matched so it cannot remove the newer live record.
            const hookId = `scheduler:${jobId}`;
            try {
                await withPluginHostCleanupTimeout(hookId, () => record.job.cleanup?.({
                    reason: params.reason,
                    sessionKey,
                    jobId,
                }));
            }
            catch (error) {
                failures.push({
                    pluginId: record.pluginId,
                    hookId,
                    error,
                });
                continue;
            }
            if (!shouldCleanup()) {
                continue;
            }
            deletePluginSessionSchedulerJob({
                pluginId: record.pluginId,
                jobId,
                sessionKey,
                expectedGeneration: record.generation,
            });
        }
    }
    const pluginIds = params.pluginId ? [params.pluginId] : [...state.schedulerJobsByPlugin.keys()];
    for (const pluginId of pluginIds) {
        if (!shouldCleanup()) {
            return failures;
        }
        const jobs = state.schedulerJobsByPlugin.get(pluginId);
        if (!jobs) {
            continue;
        }
        for (const [jobId, record] of jobs.entries()) {
            if (!shouldCleanup()) {
                return failures;
            }
            if (params.sessionKey && record.job.sessionKey !== params.sessionKey) {
                continue;
            }
            // Dynamic jobs share a process-global index. Registry retirement must only
            // clean its own records or it can delete jobs owned by another live surface.
            if (params.cleanupOwnerRegistry !== undefined &&
                record.ownerRegistry !== params.cleanupOwnerRegistry) {
                continue;
            }
            if (registryRecordKeys.has(schedulerJobKey(pluginId, jobId, record.job.sessionKey))) {
                continue;
            }
            if (params.preserveOwnerRegistry !== undefined &&
                record.ownerRegistry === params.preserveOwnerRegistry) {
                continue;
            }
            if (params.excludeJobKeys?.has(makePluginSessionSchedulerJobKey(pluginId, jobId))) {
                continue;
            }
            if (params.preserveJobIds?.has(jobId)) {
                continue;
            }
            const hookId = `scheduler:${jobId}`;
            try {
                await withPluginHostCleanupTimeout(hookId, () => record.job.cleanup?.({
                    reason: params.reason,
                    sessionKey: record.job.sessionKey,
                    jobId,
                }));
            }
            catch (error) {
                failures.push({
                    pluginId,
                    hookId,
                    error,
                });
                continue;
            }
            if (!shouldCleanup()) {
                continue;
            }
            jobs.delete(jobId);
        }
        if (jobs.size === 0) {
            state.schedulerJobsByPlugin.delete(pluginId);
        }
    }
    return failures;
}
export function clearPluginHostRuntimeState(params) {
    clearPluginRunContext(params ?? {});
    if (params?.pluginId) {
        getPluginHostRuntimeState().schedulerJobsByPlugin.delete(params.pluginId);
    }
    else if (!params?.runId) {
        const state = getPluginHostRuntimeState();
        state.schedulerJobsByPlugin.clear();
        state.pendingAgentEventHandlersByRunId.clear();
        state.closedRunIds.clear();
        state.terminalEventCleanupExpiredRunIds.clear();
    }
}
