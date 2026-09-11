// Reconciles stale or lost task registry records during maintenance passes.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isAcpTurnActive } from "../acp/control-plane/active-turns.js";
import { getAcpSessionManager } from "../acp/control-plane/manager.js";
import { listAcpSessionEntries, readAcpSessionEntry, } from "../acp/runtime/session-meta.js";
import { isBackgroundExecSessionActive } from "../agents/bash-process-control.js";
import { formatSubagentRecoveryWedgedReason, isSubagentRecoveryWedgedEntry, } from "../agents/subagents/registry/subagent-recovery-state.js";
import { resolveSessionStorePathCore } from "../config/sessions.js";
import { listSessionEntriesReadOnly, } from "../config/sessions/session-accessor.js";
import { isCronJobActive } from "../cron/active-jobs.js";
import { resolveCronTaskRecordTimestamp } from "../cron/task-run-detail.js";
import { getAgentRunContext } from "../infra/agent-run-registry.js";
import { getSessionBindingService } from "../infra/outbound/session-binding-service.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { sweepExpiredPluginStateEntries } from "../plugin-state/plugin-state-store.js";
import { runWithGatewayIndependentRootWorkAdmission } from "../process/gateway-work-admission.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { deriveSessionChatTypeFromKey, } from "../sessions/session-chat-type-shared.js";
import { isBackgroundExecTask } from "./background-exec-task-contract.js";
import { isContextEngineMaintenanceTaskOwnerActive, isContextEngineTurnMaintenanceTask, } from "./context-engine-maintenance-task-owner.js";
import { collectCronHistoryOverflowTaskIds, shouldPruneTerminalTask, } from "./cron-history-retention.js";
import { getDetachedTaskLifecycleRuntime, tryRecoverTaskBeforeMarkLost, } from "./detached-task-runtime.js";
import { isHarnessOwnedSubagentTask } from "./harness-owned-subagent-task.js";
import { deleteTaskRecordById, ensureTaskRegistryReady, getTaskById, hasActiveTaskForChildSessionKey, listTaskRecords, markTaskLostById, markTaskTerminalById, maybeDeliverTaskTerminalUpdate, resolveTaskForLookupToken, setTaskCleanupAfterById, } from "./runtime-internal.js";
import { runTaskFlowRegistryMaintenance } from "./task-flow-registry.maintenance.js";
import { configureTaskAuditTaskProvider, listTaskAuditFindings, summarizeTaskAuditFindings, } from "./task-registry.audit.js";
import { listTaskRegistryRecordsByRuntimeSourceIdFromSqlite, loadTaskRegistryStateFromSqliteReadOnlyResult, } from "./task-registry.store.sqlite.js";
import { summarizeTaskRecords } from "./task-registry.summary.js";
import { resolveEffectiveTaskCleanupAfter, resolveTaskCleanupAfter } from "./task-retention.js";
export { CRON_HISTORY_KEEP_PER_JOB } from "./cron-history-retention.js";
const log = createSubsystemLogger("tasks/task-registry-maintenance");
const TASK_RECONCILE_GRACE_MS = 5 * 60000;
const HARNESS_OWNED_SUBAGENT_RECONCILE_GRACE_MS = 30 * 60000;
const TASK_STALE_RUNNING_MS = 30 * 60000;
const TASK_SWEEP_INTERVAL_MS = 60000;
/**
 * Number of tasks to process before yielding to the event loop.
 * Keeps the main thread responsive during large sweeps.
 */
const SWEEP_YIELD_BATCH_SIZE = 25;
let sweeper = null;
let deferredSweep = null;
let sweepInProgress = false;
let configuredRuntimeAuthoritative = false;
const defaultTaskRegistryMaintenanceRuntime = {
    listAcpSessionEntries,
    readAcpSessionEntry,
    closeAcpSession: async ({ cfg, sessionKey, reason }) => {
        await getAcpSessionManager().closeSession({
            cfg,
            sessionKey,
            reason,
            discardPersistentState: true,
            clearMeta: true,
            allowBackendUnavailable: true,
            requireAcpSession: false,
        });
    },
    listSessionBindingsBySession: (sessionKey) => getSessionBindingService().listBySession(sessionKey),
    unbindSessionBindings: (input) => getSessionBindingService().unbind(input),
    listSessionEntries: listSessionEntriesReadOnly,
    resolveStorePath: resolveSessionStorePathCore,
    deriveSessionChatTypeFromKey,
    isCronJobActive,
    getAgentRunContext,
    isBackgroundExecSessionActive,
    hasActiveAcpTurn: isAcpTurnActive,
    parseAgentSessionKey,
    hasActiveTaskForChildSessionKey,
    deleteTaskRecordById,
    ensureTaskRegistryReady,
    getTaskById,
    listTaskRecords,
    markTaskLostById,
    markTaskTerminalById,
    maybeDeliverTaskTerminalUpdate,
    resolveTaskForLookupToken,
    setTaskCleanupAfterById,
    isRuntimeAuthoritative: () => configuredRuntimeAuthoritative,
    listTaskRegistryRecordsByRuntimeSourceIdFromSqlite,
};
let taskRegistryMaintenanceRuntime = defaultTaskRegistryMaintenanceRuntime;
function createCronRecoveryContext() {
    return {
        taskRowsByJobId: new Map(),
    };
}
function createBackingSessionLookupContext() {
    return {
        sessionEntriesByPath: new Map(),
        sessionChatTypesByKey: new Map(),
    };
}
function buildSessionEntryLookup(entries) {
    return {
        entriesByKey: new Map(entries.map(({ sessionKey, entry }) => [sessionKey, entry])),
    };
}
function getSessionEntryLookup(storePath, context) {
    if (!context) {
        return buildSessionEntryLookup(taskRegistryMaintenanceRuntime.listSessionEntries({ storePath }));
    }
    const cached = context.sessionEntriesByPath.get(storePath);
    if (cached) {
        return cached;
    }
    const lookup = buildSessionEntryLookup(taskRegistryMaintenanceRuntime.listSessionEntries({ storePath }));
    context.sessionEntriesByPath.set(storePath, lookup);
    return lookup;
}
function findSessionEntryByKey(lookup, sessionKey) {
    return lookup.entriesByKey.get(sessionKey);
}
function resolveSessionChatType(sessionKey, context) {
    const derive = taskRegistryMaintenanceRuntime.deriveSessionChatTypeFromKey ?? deriveSessionChatTypeFromKey;
    if (!context) {
        return derive(sessionKey);
    }
    const cached = context.sessionChatTypesByKey.get(sessionKey);
    if (cached) {
        return cached;
    }
    const chatType = derive(sessionKey);
    context.sessionChatTypesByKey.set(sessionKey, chatType);
    return chatType;
}
function findTaskSessionEntry(task, context) {
    const childSessionKey = task.childSessionKey?.trim();
    if (!childSessionKey) {
        return undefined;
    }
    const agentId = taskRegistryMaintenanceRuntime.parseAgentSessionKey(childSessionKey)?.agentId;
    const storePath = taskRegistryMaintenanceRuntime.resolveStorePath(undefined, { agentId });
    return findSessionEntryByKey(getSessionEntryLookup(storePath, context), childSessionKey);
}
function isActiveTask(task) {
    return task.status === "queued" || task.status === "running";
}
function isTerminalTask(task) {
    return !isActiveTask(task);
}
function hasLostGraceExpired(task, now) {
    const referenceAt = task.lastEventAt ?? task.startedAt ?? task.createdAt;
    const graceMs = isHarnessOwnedSubagentTask(task)
        ? HARNESS_OWNED_SUBAGENT_RECONCILE_GRACE_MS
        : TASK_RECONCILE_GRACE_MS;
    return now - referenceAt >= graceMs;
}
function isRecoverableLostCronTask(task) {
    if (task.status !== "lost") {
        return false;
    }
    const error = task.error?.trim().toLowerCase();
    return Boolean(error?.includes("backing session missing"));
}
function isCronTerminalTaskStatus(status) {
    return (status === "succeeded" ||
        status === "failed" ||
        status === "timed_out" ||
        status === "cancelled");
}
function getCronTaskRows(context, jobId) {
    const cached = context.taskRowsByJobId.get(jobId);
    if (cached) {
        return cached;
    }
    let rows;
    try {
        rows = taskRegistryMaintenanceRuntime.listTaskRegistryRecordsByRuntimeSourceIdFromSqlite({
            runtime: "cron",
            sourceId: jobId,
        });
    }
    catch {
        rows = [];
    }
    context.taskRowsByJobId.set(jobId, rows);
    return rows;
}
function resolveDurableCronTaskRecovery(task, context) {
    if (task.runtime !== "cron" || (!isActiveTask(task) && !isRecoverableLostCronTask(task))) {
        return undefined;
    }
    const jobId = task.sourceId?.trim();
    if (!jobId) {
        return undefined;
    }
    if (taskRegistryMaintenanceRuntime.isRuntimeAuthoritative() &&
        taskRegistryMaintenanceRuntime.isCronJobActive(jobId)) {
        return undefined;
    }
    const row = getCronTaskRows(context, jobId).find((candidate) => candidate.taskId === task.taskId ||
        (Boolean(task.runId?.trim()) && candidate.runId === task.runId));
    if (!row || !isCronTerminalTaskStatus(row.status)) {
        return undefined;
    }
    const endedAt = resolveCronTaskRecordTimestamp(row);
    return {
        status: row.status,
        endedAt,
        lastEventAt: row.lastEventAt ?? endedAt,
        ...(row.error !== undefined ? { error: row.error } : {}),
        ...(row.terminalSummary !== undefined ? { terminalSummary: row.terminalSummary } : {}),
        ...(row.detail !== undefined ? { detail: row.detail } : {}),
    };
}
function hasActiveCliRun(task) {
    const candidateRunIds = [task.sourceId, task.runId];
    for (const candidate of candidateRunIds) {
        const runId = candidate?.trim();
        if (runId && taskRegistryMaintenanceRuntime.getAgentRunContext(runId)) {
            return true;
        }
    }
    return false;
}
function hasCliRunIdentity(task) {
    return [task.sourceId, task.runId].some((candidate) => Boolean(candidate?.trim()));
}
function hasBackingSession(task, context) {
    const hasProcessLocalLiveness = task.runtime === "cron" || task.runtime === "cli" || task.runtime === "acp";
    // Only the Gateway owns these process-local liveness registries. A standalone
    // maintenance process must stay conservative when its local registries are empty.
    if (hasProcessLocalLiveness && !taskRegistryMaintenanceRuntime.isRuntimeAuthoritative()) {
        return true;
    }
    if (task.runtime === "cron") {
        const jobId = task.sourceId?.trim();
        return jobId ? taskRegistryMaintenanceRuntime.isCronJobActive(jobId) : false;
    }
    if (isBackgroundExecTask(task)) {
        const processSessionId = task.sourceId?.trim();
        return Boolean(processSessionId &&
            taskRegistryMaintenanceRuntime.isBackgroundExecSessionActive?.(processSessionId));
    }
    if (isContextEngineTurnMaintenanceTask(task)) {
        // Only the authoritative Gateway owns the process-local liveness set.
        return !taskRegistryMaintenanceRuntime.isRuntimeAuthoritative()
            ? true
            : isContextEngineMaintenanceTaskOwnerActive(task.taskId);
    }
    if (task.runtime === "cli" && hasActiveCliRun(task)) {
        return true;
    }
    if (task.runtime === "cli" && hasCliRunIdentity(task)) {
        return false;
    }
    const childSessionKey = task.childSessionKey?.trim();
    if (!childSessionKey) {
        return !isHarnessOwnedSubagentTask(task);
    }
    if (task.runtime === "acp") {
        // The persisted entry survives a crash, so only a live in-process turn proves the ACP run is alive.
        return taskRegistryMaintenanceRuntime.hasActiveAcpTurn(childSessionKey);
    }
    if (task.runtime === "subagent" || task.runtime === "cli") {
        if (task.runtime === "cli") {
            const chatType = resolveSessionChatType(childSessionKey, context);
            if (chatType === "channel" || chatType === "group" || chatType === "direct") {
                return false;
            }
        }
        const entry = findTaskSessionEntry(task, context);
        if (task.runtime === "subagent" && isSubagentRecoveryWedgedEntry(entry)) {
            return false;
        }
        return Boolean(entry);
    }
    return true;
}
function resolveTaskLostError(task, context) {
    if (isContextEngineTurnMaintenanceTask(task)) {
        return "owning process exited";
    }
    if (isHarnessOwnedSubagentTask(task)) {
        return "Native subagent stopped reporting progress";
    }
    if (task.runtime === "subagent") {
        const entry = findTaskSessionEntry(task, context);
        if (entry && isSubagentRecoveryWedgedEntry(entry)) {
            return formatSubagentRecoveryWedgedReason(entry);
        }
    }
    return "backing session missing";
}
function shouldMarkLost(task, now, context) {
    if (!isActiveTask(task)) {
        return false;
    }
    if (!hasLostGraceExpired(task, now)) {
        return false;
    }
    return !hasBackingSession(task, context);
}
function hasTaskLostDecisionInputChanged(before, after) {
    return (before.status !== after.status ||
        before.runtime !== after.runtime ||
        before.childSessionKey !== after.childSessionKey ||
        before.sourceId !== after.sourceId ||
        before.runId !== after.runId ||
        before.createdAt !== after.createdAt ||
        before.startedAt !== after.startedAt ||
        before.lastEventAt !== after.lastEventAt);
}
function hasDetachedTaskRecoveryHook() {
    return Boolean(getDetachedTaskLifecycleRuntime().tryRecoverTaskBeforeMarkLost);
}
function shouldStampCleanupAfter(task) {
    return isTerminalTask(task) && typeof task.cleanupAfter !== "number";
}
function taskReferenceAt(task) {
    return task.lastEventAt ?? task.startedAt ?? task.createdAt;
}
function getNormalizedTaskChildSessionKey(task) {
    return normalizeOptionalString(task.childSessionKey);
}
function getAcpSessionParentKeys(acpEntry) {
    return [
        normalizeOptionalString(acpEntry.entry?.spawnedBy),
        normalizeOptionalString(acpEntry.entry?.parentSessionKey),
    ].filter((value) => Boolean(value));
}
function isParentOwnedAcpSessionTask(task, acpEntry) {
    const entry = acpEntry?.entry;
    if (!entry) {
        return false;
    }
    const ownerKey = normalizeOptionalString(task.ownerKey);
    const requesterKey = normalizeOptionalString(task.requesterSessionKey);
    const parentKeys = getAcpSessionParentKeys({ entry });
    return parentKeys.some((parentKey) => parentKey === ownerKey || parentKey === requesterKey);
}
function isParentOwnedAcpSessionEntry(acpEntry) {
    return getAcpSessionParentKeys(acpEntry).length > 0;
}
function hasActiveSessionBinding(sessionKey) {
    const listBindings = taskRegistryMaintenanceRuntime.listSessionBindingsBySession;
    if (!listBindings) {
        return true;
    }
    try {
        return listBindings(sessionKey).some((binding) => binding.status !== "ended");
    }
    catch {
        return true;
    }
}
function shouldCloseTerminalAcpSession(task) {
    if (task.runtime !== "acp" || isActiveTask(task)) {
        return false;
    }
    const sessionKey = getNormalizedTaskChildSessionKey(task);
    if (!sessionKey ||
        taskRegistryMaintenanceRuntime.hasActiveTaskForChildSessionKey({
            sessionKey,
            excludeTaskId: task.taskId,
        })) {
        return false;
    }
    const acpEntry = taskRegistryMaintenanceRuntime.readAcpSessionEntry({
        sessionKey,
        agentId: task.agentId,
        clone: false,
    });
    if (!acpEntry || acpEntry.storeReadFailed || !acpEntry.acp) {
        return false;
    }
    if (!isParentOwnedAcpSessionTask(task, acpEntry)) {
        return false;
    }
    if (acpEntry.acp.mode === "oneshot") {
        return true;
    }
    return !hasActiveSessionBinding(sessionKey);
}
function shouldCloseOrphanedParentOwnedAcpSession(acpEntry) {
    if (!acpEntry.entry || !acpEntry.acp || !isParentOwnedAcpSessionEntry(acpEntry)) {
        return false;
    }
    const sessionKey = normalizeOptionalString(acpEntry.sessionKey);
    if (!sessionKey ||
        taskRegistryMaintenanceRuntime.hasActiveTaskForChildSessionKey({ sessionKey })) {
        return false;
    }
    if (acpEntry.acp.mode === "oneshot") {
        return true;
    }
    return !hasActiveSessionBinding(sessionKey);
}
async function cleanupTerminalAcpSession(task) {
    if (!shouldCloseTerminalAcpSession(task)) {
        return;
    }
    const sessionKey = getNormalizedTaskChildSessionKey(task);
    if (!sessionKey) {
        return;
    }
    const acpEntry = taskRegistryMaintenanceRuntime.readAcpSessionEntry({
        sessionKey,
        agentId: task.agentId,
        clone: false,
    });
    const closeAcpSession = taskRegistryMaintenanceRuntime.closeAcpSession;
    if (!acpEntry || !closeAcpSession) {
        return;
    }
    try {
        await closeAcpSession({
            cfg: acpEntry.cfg,
            sessionKey,
            reason: "terminal-task-cleanup",
        });
    }
    catch (error) {
        log.warn("Failed to close terminal ACP session during task maintenance", {
            sessionKey,
            taskId: task.taskId,
            error,
        });
        return;
    }
    try {
        await taskRegistryMaintenanceRuntime.unbindSessionBindings?.({
            targetSessionKey: sessionKey,
            reason: "terminal-task-cleanup",
        });
    }
    catch (error) {
        log.warn("Failed to unbind terminal ACP session during task maintenance", {
            sessionKey,
            taskId: task.taskId,
            error,
        });
    }
}
async function cleanupOrphanedParentOwnedAcpSessions() {
    let acpSessions;
    try {
        acpSessions = await taskRegistryMaintenanceRuntime.listAcpSessionEntries({ clone: false });
    }
    catch (error) {
        log.warn("Failed to list ACP sessions during task maintenance", { error });
        return;
    }
    const seenSessionKeys = new Set();
    for (const acpEntry of acpSessions) {
        const sessionKey = normalizeOptionalString(acpEntry.sessionKey);
        if (!sessionKey || seenSessionKeys.has(sessionKey)) {
            continue;
        }
        seenSessionKeys.add(sessionKey);
        if (!shouldCloseOrphanedParentOwnedAcpSession(acpEntry)) {
            continue;
        }
        const closeAcpSession = taskRegistryMaintenanceRuntime.closeAcpSession;
        if (!closeAcpSession) {
            continue;
        }
        try {
            await closeAcpSession({
                cfg: acpEntry.cfg,
                sessionKey,
                reason: "orphaned-parent-task-cleanup",
            });
        }
        catch (error) {
            log.warn("Failed to close orphaned parent-owned ACP session during task maintenance", {
                sessionKey,
                error,
            });
            continue;
        }
        try {
            await taskRegistryMaintenanceRuntime.unbindSessionBindings?.({
                targetSessionKey: sessionKey,
                reason: "orphaned-parent-task-cleanup",
            });
        }
        catch (error) {
            log.warn("Failed to unbind orphaned parent-owned ACP session during task maintenance", {
                sessionKey,
                error,
            });
        }
    }
}
function markTaskLost(task, now, context) {
    const lostAt = task.endedAt ?? now;
    const cleanupAfter = resolveEffectiveTaskCleanupAfter({
        ...task,
        status: "lost",
        endedAt: lostAt,
    });
    const updated = taskRegistryMaintenanceRuntime.markTaskLostById({
        taskId: task.taskId,
        endedAt: lostAt,
        lastEventAt: now,
        error: task.error ?? resolveTaskLostError(task, context),
        cleanupAfter,
    }) ?? task;
    void taskRegistryMaintenanceRuntime.maybeDeliverTaskTerminalUpdate(updated.taskId);
    return updated;
}
function markTaskRecovered(task, recovery) {
    const updated = taskRegistryMaintenanceRuntime.markTaskTerminalById({
        taskId: task.taskId,
        status: recovery.status,
        endedAt: recovery.endedAt,
        lastEventAt: recovery.lastEventAt,
        error: recovery.error,
        ...(recovery.terminalSummary !== undefined
            ? { terminalSummary: recovery.terminalSummary, preserveTerminalSummary: true }
            : {}),
        ...(recovery.detail !== undefined ? { detail: recovery.detail } : {}),
    }) ?? projectTaskRecovered(task, recovery);
    void taskRegistryMaintenanceRuntime.maybeDeliverTaskTerminalUpdate(updated.taskId);
    return updated;
}
function projectTaskRecovered(task, recovery) {
    const projected = {
        ...task,
        status: recovery.status,
        endedAt: recovery.endedAt,
        lastEventAt: recovery.lastEventAt,
        error: recovery.error,
        ...(recovery.terminalSummary !== undefined
            ? { terminalSummary: recovery.terminalSummary }
            : {}),
        ...(recovery.detail !== undefined ? { detail: recovery.detail } : {}),
    };
    if (recovery.error === undefined) {
        delete projected.error;
    }
    return {
        ...projected,
        ...(typeof projected.cleanupAfter === "number"
            ? {}
            : { cleanupAfter: resolveTaskCleanupAfter(projected) }),
    };
}
function projectTaskLost(task, now, context) {
    const projected = {
        ...task,
        status: "lost",
        endedAt: task.endedAt ?? now,
        lastEventAt: now,
        error: task.error ?? resolveTaskLostError(task, context),
    };
    return {
        ...projected,
        ...(typeof projected.cleanupAfter === "number"
            ? {}
            : { cleanupAfter: resolveTaskCleanupAfter(projected) }),
    };
}
function reconcileTaskRecordForOperatorInspectionWithContexts(task, context, backingSessionContext) {
    const cronRecovery = resolveDurableCronTaskRecovery(task, context);
    if (cronRecovery) {
        return projectTaskRecovered(task, cronRecovery);
    }
    const now = Date.now();
    if (!shouldMarkLost(task, now, backingSessionContext)) {
        return task;
    }
    return projectTaskLost(task, now, backingSessionContext);
}
function reconcileTaskRecordForOperatorInspection(task, context = createCronRecoveryContext()) {
    return reconcileTaskRecordForOperatorInspectionWithContexts(task, context, createBackingSessionLookupContext());
}
function reconcileTaskRecordsForOperatorInspection(tasks) {
    const cronRecoveryContext = createCronRecoveryContext();
    const backingSessionContext = createBackingSessionLookupContext();
    return tasks.map((task) => reconcileTaskRecordForOperatorInspectionWithContexts(task, cronRecoveryContext, backingSessionContext));
}
export function reconcileInspectableTasks() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    return reconcileTaskRecordsForOperatorInspection(taskRegistryMaintenanceRuntime.listTaskRecords());
}
/** Reads and reconciles persisted tasks without initializing the process task runtime. */
export function listInspectableTasksReadOnly() {
    return inspectTasksReadOnly().tasks;
}
export function inspectTasksReadOnly() {
    const loaded = loadTaskRegistryStateFromSqliteReadOnlyResult();
    return {
        state: loaded.state,
        tasks: reconcileTaskRecordsForOperatorInspection([...loaded.snapshot.tasks.values()]),
    };
}
configureTaskAuditTaskProvider(reconcileInspectableTasks);
function isTaskRestartBlocker(task) {
    // A task that is merely queued has not started user work yet; durable queued
    // work can survive a gateway restart and should not indefinitely block one.
    // Likewise, stale records that still say "running" but already have endedAt
    // are registry inconsistencies, not live restart blockers.
    return task.status === "running" && !task.endedAt;
}
export function getInspectableActiveTaskRestartBlockers() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    // Reconciliation can retire a blocker, never revive a non-blocker. Select first
    // so frequent restart polls do not clone and sort retained terminal history.
    const candidates = taskRegistryMaintenanceRuntime.listTaskRecords(isTaskRestartBlocker);
    const blockers = [];
    for (const task of reconcileTaskRecordsForOperatorInspection(candidates)) {
        if (!isTaskRestartBlocker(task)) {
            continue;
        }
        const blocker = {
            taskId: task.taskId,
            status: task.status,
            runtime: task.runtime,
        };
        if (task.runId) {
            blocker.runId = task.runId;
        }
        if (task.label) {
            blocker.label = task.label;
        }
        if (task.task) {
            blocker.title = task.task;
        }
        blockers.push(blocker);
    }
    return blockers;
}
export function getInspectableTaskRegistrySummary(tasks = reconcileInspectableTasks()) {
    return summarizeTaskRecords(tasks);
}
export function getInspectableTaskAuditSummary() {
    return summarizeTaskAuditFindings(getInspectableTaskAuditFindings());
}
export function getInspectableTaskAuditFindings(tasks = reconcileInspectableTasks()) {
    return listTaskAuditFindings({ tasks });
}
export function reconcileTaskLookupToken(token) {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    const task = taskRegistryMaintenanceRuntime.resolveTaskForLookupToken(token);
    return task ? reconcileTaskRecordForOperatorInspection(task) : undefined;
}
// Preview is synchronous and cannot call the async detached-task recovery hook,
// so hook-recovered tasks are counted under reconciled here. Durable cron
// recovery is synchronous and can be previewed exactly.
export function previewTaskRegistryMaintenance() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    const now = Date.now();
    let reconciled = 0;
    let recovered = 0;
    let cleanupStamped = 0;
    let pruned = 0;
    const cronRecoveryContext = createCronRecoveryContext();
    const backingSessionContext = createBackingSessionLookupContext();
    const tasks = taskRegistryMaintenanceRuntime.listTaskRecords();
    const cronHistoryOverflowTaskIds = collectCronHistoryOverflowTaskIds(tasks);
    for (const task of tasks) {
        if (resolveDurableCronTaskRecovery(task, cronRecoveryContext)) {
            recovered += 1;
            continue;
        }
        if (shouldMarkLost(task, now, backingSessionContext)) {
            reconciled += 1;
            continue;
        }
        if (shouldPruneTerminalTask(task, now, cronHistoryOverflowTaskIds)) {
            pruned += 1;
            continue;
        }
        if (shouldStampCleanupAfter(task)) {
            cleanupStamped += 1;
        }
    }
    return { reconciled, recovered, cleanupStamped, pruned };
}
function explainActiveTaskRetention(params) {
    if (!hasLostGraceExpired(params.task, params.now)) {
        return { decision: "retained", reason: "lost_grace_pending" };
    }
    if (params.task.runtime === "subagent") {
        const entry = findTaskSessionEntry(params.task, params.context);
        if (entry && isSubagentRecoveryWedgedEntry(entry)) {
            return {
                decision: "would_reconcile",
                reason: "subagent_recovery_wedged",
                detail: formatSubagentRecoveryWedgedReason(entry),
            };
        }
    }
    if (!hasBackingSession(params.task, params.context)) {
        return { decision: "would_reconcile", reason: "backing_session_missing" };
    }
    if (params.task.runtime === "cron" && !taskRegistryMaintenanceRuntime.isRuntimeAuthoritative()) {
        return { decision: "retained", reason: "cron_runtime_not_authoritative" };
    }
    if (params.task.runtime === "acp" && !taskRegistryMaintenanceRuntime.isRuntimeAuthoritative()) {
        return { decision: "retained", reason: "acp_runtime_not_authoritative" };
    }
    if (params.task.runtime === "cli" && !taskRegistryMaintenanceRuntime.isRuntimeAuthoritative()) {
        return { decision: "retained", reason: "cli_runtime_not_authoritative" };
    }
    if (params.task.runtime === "cli" && hasActiveCliRun(params.task)) {
        return { decision: "retained", reason: "active_cli_run" };
    }
    if (isBackgroundExecTask(params.task)) {
        return { decision: "retained", reason: "active_background_exec" };
    }
    return { decision: "retained", reason: "backing_session_present" };
}
export function getTaskRegistryMaintenanceDiagnostics() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    const now = Date.now();
    const cronRecoveryContext = createCronRecoveryContext();
    const backingSessionContext = createBackingSessionLookupContext();
    const staleRunningTasks = [];
    for (const task of taskRegistryMaintenanceRuntime.listTaskRecords()) {
        if (task.status !== "running") {
            continue;
        }
        const ageMs = Math.max(0, now - taskReferenceAt(task));
        if (ageMs < TASK_STALE_RUNNING_MS) {
            continue;
        }
        if (resolveDurableCronTaskRecovery(task, cronRecoveryContext)) {
            continue;
        }
        const decision = explainActiveTaskRetention({ task, now, context: backingSessionContext });
        staleRunningTasks.push({
            taskId: task.taskId,
            runtime: task.runtime,
            status: task.status,
            decision: decision.decision,
            reason: decision.reason,
            ageMs,
            ...(decision.detail ? { detail: decision.detail } : {}),
            ...(task.childSessionKey ? { childSessionKey: task.childSessionKey } : {}),
            ...(task.runId ? { runId: task.runId } : {}),
        });
    }
    return { staleRunningTasks };
}
/**
 * Yield control back to the event loop so that pending I/O callbacks,
 * timers, and incoming requests can be processed between batches of
 * synchronous task-registry maintenance work.
 */
function yieldToEventLoop() {
    return new Promise((resolve) => {
        setImmediate(resolve);
    });
}
function startScheduledSweep() {
    if (sweepInProgress) {
        return;
    }
    sweepInProgress = true;
    const clearSweepInProgress = () => {
        sweepInProgress = false;
    };
    void runWithGatewayIndependentRootWorkAdmission(async () => {
        // Flow retention reads linked task activity, so reconcile the task owner first.
        // Reversing this order can preserve phantom active work for another sweep.
        await sweepTaskRegistry();
        await runTaskFlowRegistryMaintenance();
    }).then(clearSweepInProgress, clearSweepInProgress);
}
export async function runTaskRegistryMaintenance() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    const now = Date.now();
    let reconciled = 0;
    let recovered = 0;
    let cleanupStamped = 0;
    let pruned = 0;
    const tasks = taskRegistryMaintenanceRuntime.listTaskRecords();
    const cronHistoryOverflowTaskIds = collectCronHistoryOverflowTaskIds(tasks);
    const cronRecoveryContext = createCronRecoveryContext();
    const backingSessionContext = createBackingSessionLookupContext();
    const recoveryHookRegistered = hasDetachedTaskRecoveryHook();
    let processed = 0;
    for (const task of tasks) {
        const current = taskRegistryMaintenanceRuntime.getTaskById(task.taskId);
        if (!current) {
            continue;
        }
        const cronRecovery = resolveDurableCronTaskRecovery(current, cronRecoveryContext);
        if (cronRecovery) {
            const next = markTaskRecovered(current, cronRecovery);
            if (next.status !== current.status) {
                recovered += 1;
            }
            processed += 1;
            if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                await yieldToEventLoop();
            }
            continue;
        }
        if (shouldMarkLost(current, now, backingSessionContext)) {
            const recovery = await tryRecoverTaskBeforeMarkLost({
                taskId: current.taskId,
                runtime: current.runtime,
                task: current,
                now,
            });
            const freshAfterHook = taskRegistryMaintenanceRuntime.getTaskById(current.taskId);
            if (!freshAfterHook) {
                processed += 1;
                if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                    await yieldToEventLoop();
                }
                continue;
            }
            // Recovery yields to runtime owners. Recheck every liveness source from a
            // fresh snapshot when recovery could have changed persisted backing.
            const lostContext = recoveryHookRegistered || hasTaskLostDecisionInputChanged(current, freshAfterHook)
                ? createBackingSessionLookupContext()
                : backingSessionContext;
            if (!shouldMarkLost(freshAfterHook, now, lostContext)) {
                processed += 1;
                if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                    await yieldToEventLoop();
                }
                continue;
            }
            if (recovery.recovered) {
                recovered += 1;
                processed += 1;
                if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                    await yieldToEventLoop();
                }
                continue;
            }
            const next = markTaskLost(freshAfterHook, now, lostContext);
            if (next.status === "lost") {
                reconciled += 1;
            }
            processed += 1;
            if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                await yieldToEventLoop();
            }
            continue;
        }
        await cleanupTerminalAcpSession(current);
        if (shouldPruneTerminalTask(current, now, cronHistoryOverflowTaskIds) &&
            taskRegistryMaintenanceRuntime.deleteTaskRecordById(current.taskId)) {
            pruned += 1;
            processed += 1;
            if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
                await yieldToEventLoop();
            }
            continue;
        }
        if (shouldStampCleanupAfter(current)) {
            if (taskRegistryMaintenanceRuntime.setTaskCleanupAfterById({
                taskId: current.taskId,
                cleanupAfter: resolveTaskCleanupAfter(current),
            })) {
                cleanupStamped += 1;
            }
        }
        processed += 1;
        if (processed % SWEEP_YIELD_BATCH_SIZE === 0) {
            await yieldToEventLoop();
        }
    }
    await cleanupOrphanedParentOwnedAcpSessions();
    try {
        // Task-registry readiness has already opened the shared state database.
        // Sweep plugin TTL rows even when no plugin namespace was opened this process,
        // so expired state from removed accounts is reclaimed after restart.
        sweepExpiredPluginStateEntries();
    }
    catch (error) {
        log.warn("Failed to sweep expired plugin state entries", { error });
    }
    return { reconciled, recovered, cleanupStamped, pruned };
}
export async function sweepTaskRegistry() {
    return runTaskRegistryMaintenance();
}
export function startTaskRegistryMaintenance() {
    taskRegistryMaintenanceRuntime.ensureTaskRegistryReady();
    deferredSweep = setTimeout(() => {
        deferredSweep = null;
        startScheduledSweep();
    }, 5000);
    deferredSweep.unref?.();
    if (sweeper) {
        return;
    }
    sweeper = setInterval(startScheduledSweep, TASK_SWEEP_INTERVAL_MS);
    sweeper.unref?.();
}
export function stopTaskRegistryMaintenance() {
    if (deferredSweep) {
        clearTimeout(deferredSweep);
        deferredSweep = null;
    }
    if (sweeper) {
        clearInterval(sweeper);
        sweeper = null;
    }
    sweepInProgress = false;
}
export function setTaskRegistryMaintenanceRuntimeForTests(runtime) {
    taskRegistryMaintenanceRuntime = runtime;
}
export function resetTaskRegistryMaintenanceRuntimeForTests() {
    taskRegistryMaintenanceRuntime = defaultTaskRegistryMaintenanceRuntime;
    configuredRuntimeAuthoritative = false;
}
export function configureTaskRegistryMaintenance(options) {
    if (options?.runtimeAuthoritative !== undefined) {
        configuredRuntimeAuthoritative = options.runtimeAuthoritative;
    }
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
