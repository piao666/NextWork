import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { classifyAgentRunTerminalOutcome, } from "../agents/agent-run-terminal-outcome.js";
import { SUBAGENT_KILL_TASK_ERROR } from "./detached-task-runtime-contract.js";
import { isTerminalTaskStatus } from "./task-executor-policy.js";
import { isTerminalTaskFlow } from "./task-flow-registry.types.js";
import { ensureTaskFlowRegistryReady, getTaskFlowById } from "./task-flow-runtime-internal.js";
class ParentFlowLinkError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = "ParentFlowLinkError";
    }
}
export function isParentFlowLinkError(error) {
    return error instanceof ParentFlowLinkError;
}
export function isActiveTaskStatus(status) {
    return status === "queued" || status === "running";
}
export function assertTaskOwner(params) {
    const ownerKey = params.ownerKey.trim();
    if (!ownerKey && params.scopeKind !== "system") {
        throw new Error("Task ownerKey is required.");
    }
}
export function assertParentFlowLinkAllowed(params) {
    const flowId = params.parentFlowId?.trim();
    if (!flowId) {
        return;
    }
    if (params.scopeKind !== "session") {
        throw new ParentFlowLinkError("scope_kind_not_session", "Only session-scoped tasks can link to flows.", { flowId });
    }
    const flow = getTaskFlowById(flowId);
    if (!flow) {
        throw new ParentFlowLinkError("parent_flow_not_found", `Parent flow not found: ${flowId}`, {
            flowId,
        });
    }
    if (normalizeOptionalString(flow.ownerKey) !== normalizeOptionalString(params.ownerKey)) {
        throw new ParentFlowLinkError("owner_key_mismatch", "Task ownerKey must match parent flow ownerKey.", { flowId });
    }
    if (flow.cancelRequestedAt != null) {
        throw new ParentFlowLinkError("cancel_requested", "Parent flow cancellation has already been requested.", { flowId, status: flow.status });
    }
    if (isTerminalTaskFlow(flow)) {
        throw new ParentFlowLinkError("terminal", `Parent flow is already ${flow.status}.`, {
            flowId,
            status: flow.status,
        });
    }
}
export function ensureLinkedTaskFlowRegistryReady(task) {
    if (task.parentFlowId?.trim()) {
        ensureTaskFlowRegistryReady();
    }
}
export function ensureDeliveryStatus(params) {
    if (params.scopeKind === "system") {
        return "not_applicable";
    }
    return params.ownerKey.trim() ? "pending" : "parent_missing";
}
export function ensureNotifyPolicy(params) {
    if (params.notifyPolicy) {
        return params.notifyPolicy;
    }
    const deliveryStatus = params.deliveryStatus ??
        ensureDeliveryStatus({
            ownerKey: params.ownerKey,
            scopeKind: params.scopeKind,
        });
    return deliveryStatus === "not_applicable" ? "silent" : "done_only";
}
export function resolveTaskScopeKind(params) {
    if (params.scopeKind) {
        return params.scopeKind;
    }
    return params.requesterSessionKey.trim() ? "session" : "system";
}
export function resolveTaskRequesterSessionKey(params) {
    const requesterSessionKey = params.requesterSessionKey?.trim();
    if (requesterSessionKey) {
        return requesterSessionKey;
    }
    if (params.scopeKind === "system") {
        return "";
    }
    return params.ownerKey?.trim() ?? "";
}
export function resolveTaskOwnerKey(params) {
    return params.ownerKey?.trim() || params.requesterSessionKey.trim();
}
export function normalizeTaskSummary(value) {
    const normalized = value?.replace(/\s+/g, " ").trim();
    return normalized || undefined;
}
export function normalizeTaskStatus(value) {
    return value === "running" ||
        value === "queued" ||
        value === "succeeded" ||
        value === "failed" ||
        value === "timed_out" ||
        value === "cancelled" ||
        value === "lost"
        ? value
        : "queued";
}
function normalizeTaskTerminalOutcome(value) {
    return value === "succeeded" || value === "blocked" ? value : undefined;
}
export function shouldApplyRunScopedStatusUpdate(params) {
    if (params.currentRuntime === "subagent" &&
        params.nextStatus === "cancelled" &&
        params.nextError === SUBAGENT_KILL_TASK_ERROR &&
        isTerminalTaskStatus(params.currentStatus) &&
        !(params.currentStatus === "cancelled" && params.currentError === SUBAGENT_KILL_TASK_ERROR)) {
        // The kill marker is provisional. It may refresh only its own tombstone;
        // canonical completion or operator cancellation already won this race.
        return false;
    }
    if (params.currentStatus === params.nextStatus) {
        return true;
    }
    if (!isTerminalTaskStatus(params.currentStatus)) {
        return true;
    }
    if (!isTerminalTaskStatus(params.nextStatus)) {
        return false;
    }
    // Direct subagent termination is provisional. An operator cancellation is
    // sticky only against outcomes that completed at or after cancellation.
    if (params.currentStatus === "cancelled" &&
        (params.nextStatus === "succeeded" ||
            params.nextStatus === "failed" ||
            params.nextStatus === "timed_out")) {
        const canonicalOutcomePredatesCancellation = params.currentRuntime === "subagent" &&
            params.currentEndedAt !== undefined &&
            params.nextEndedAt !== undefined &&
            params.nextEndedAt < params.currentEndedAt;
        return (canonicalOutcomePredatesCancellation ||
            (params.currentRuntime === "subagent" &&
                Boolean(params.currentChildSessionKey?.trim()) &&
                params.currentError === SUBAGENT_KILL_TASK_ERROR));
    }
    return params.currentStatus === "succeeded" && params.nextStatus !== "lost";
}
export function resolveTaskTerminalOutcome(params) {
    const normalized = normalizeTaskTerminalOutcome(params.terminalOutcome);
    if (normalized) {
        return normalized;
    }
    return params.status === "succeeded" ? "succeeded" : undefined;
}
const TASK_STATUS_BY_TERMINAL_CLASSIFICATION = {
    success: "succeeded",
    timeout: "timed_out",
    cancellation: "cancelled",
    failure: "failed",
};
export function mapAgentRunTerminalOutcomeToTaskStatus(outcome) {
    return TASK_STATUS_BY_TERMINAL_CLASSIFICATION[classifyAgentRunTerminalOutcome(outcome)];
}
export function resolveTaskLifecycleTerminalError(params) {
    // A runner abort can race either an accepted task cancellation or a real
    // completion. Keep it provisional until the task-control owner decides.
    return params.runtime === "subagent" &&
        params.status === "cancelled" &&
        params.terminalReason !== "superseded"
        ? SUBAGENT_KILL_TASK_ERROR
        : params.error;
}
export function appendTaskEvent(event) {
    const summary = normalizeTaskSummary(event.summary);
    return {
        at: event.at,
        kind: event.kind,
        ...(summary ? { summary } : {}),
    };
}
