import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { ADMIN_SCOPE, APPROVALS_SCOPE } from "../method-scopes.js";
import { operatorSessionCap } from "../operator-role-policy.js";
import { createSessionListEntryFilter, resolveSessionSharingTarget } from "../session-sharing.js";
const APPROVAL_NOT_FOUND_DETAILS = {
    reason: ErrorCodes.APPROVAL_NOT_FOUND,
    remediation: "Re-request the action; pending approvals are cleared after expiry or restart.",
};
function normalizeApprovalIdentity(value) {
    return normalizeOptionalString(value) ?? null;
}
export function normalizeApprovalIdentities(values) {
    const normalized = new Set();
    for (const value of values ?? []) {
        const identity = normalizeApprovalIdentity(value);
        if (identity) {
            normalized.add(identity);
        }
    }
    return [...normalized];
}
export function canAccessApprovalSession(params) {
    if (operatorSessionCap(params.client, params.cfg) !== "none") {
        return true;
    }
    const visibilityFilter = createSessionListEntryFilter({ client: params.client, cfg: params.cfg });
    if (!visibilityFilter) {
        return true;
    }
    const sessionKey = normalizeOptionalString(params.sessionKey);
    if (!sessionKey) {
        return false;
    }
    const agentId = normalizeOptionalString(params.agentId);
    const target = resolveSessionSharingTarget({
        cfg: params.cfg,
        sessionKey,
        ...(agentId ? { agentId } : {}),
    });
    return Boolean(target && visibilityFilter(target.storeKey, target.entry));
}
export function isApprovalRecordVisibleToClient(params) {
    const scopes = Array.isArray(params.client?.connect?.scopes) ? params.client.connect.scopes : [];
    if (scopes.includes(ADMIN_SCOPE)) {
        return true;
    }
    if (params.cfg) {
        const source = isRecord(params.record.request) ? params.record.request : undefined;
        if (!canAccessApprovalSession({
            cfg: params.cfg,
            client: params.client,
            sessionKey: normalizeOptionalString(source?.sessionKey),
            agentId: normalizeOptionalString(source?.agentId),
        })) {
            return false;
        }
    }
    const requestedByDeviceId = normalizeApprovalIdentity(params.record.requestedByDeviceId);
    const requestedByClientId = normalizeApprovalIdentity(params.record.requestedByClientId);
    const hasApprovalsScope = scopes.includes(APPROVALS_SCOPE);
    if (hasApprovalsScope && params.client?.internal?.approvalRuntime === true) {
        return true;
    }
    const approvalReviewerDeviceIds = normalizeApprovalIdentities(params.record.approvalReviewerDeviceIds);
    const clientDeviceId = normalizeApprovalIdentity(params.client?.connect?.device?.id);
    if (hasApprovalsScope && clientDeviceId && approvalReviewerDeviceIds.includes(clientDeviceId)) {
        return true;
    }
    // Legacy adapters retain exact requester connection/device authority.
    if (requestedByDeviceId) {
        return requestedByDeviceId === clientDeviceId;
    }
    const requestedByConnId = normalizeApprovalIdentity(params.record.requestedByConnId);
    if (requestedByConnId) {
        return requestedByConnId === normalizeApprovalIdentity(params.client?.connId);
    }
    if (requestedByClientId || approvalReviewerDeviceIds.length > 0) {
        return false;
    }
    // Pre-binding pending approvals remain operable after upgrades and restarts.
    return true;
}
export function listVisiblePendingApprovalRequests(params) {
    return params.manager
        .listPendingRecords()
        .filter((record) => isApprovalRecordVisibleToClient({
        record,
        client: params.client ?? null,
        ...(params.cfg ? { cfg: params.cfg } : {}),
    }))
        .map(({ id, request, createdAtMs, expiresAtMs }) => {
        const approval = { id, request, createdAtMs, expiresAtMs };
        return params.approvalKind
            ? Object.assign(approval, { approvalKind: params.approvalKind })
            : approval;
    });
}
function resolveLookupError(params) {
    if (params.resolvedId.kind === "none" ||
        (params.resolvedId.kind === "ambiguous" && !params.exposeAmbiguousPrefixError)) {
        return "missing";
    }
    return {
        code: ErrorCodes.INVALID_REQUEST,
        message: "ambiguous approval id prefix; use the full id",
    };
}
function resolveApprovalRecordForState(params, expectedState) {
    const resolvedId = params.manager.lookupApprovalId(params.inputId, {
        includeResolved: expectedState === "resolved",
        filter: (record) => isApprovalRecordVisibleToClient({
            record,
            client: params.client ?? null,
            ...(params.cfg ? { cfg: params.cfg } : {}),
        }) &&
            (params.recordFilter?.(record) ?? true),
    });
    if (resolvedId.kind !== "exact" && resolvedId.kind !== "prefix") {
        return { ok: false, response: resolveLookupError({ ...params, resolvedId }) };
    }
    const snapshot = params.manager.getSnapshot(resolvedId.id);
    const isResolved = snapshot?.resolvedAtMs !== undefined;
    return !snapshot || isResolved !== (expectedState === "resolved")
        ? { ok: false, response: "missing" }
        : { ok: true, approvalId: resolvedId.id, snapshot };
}
export function resolvePendingApprovalRecord(params) {
    return resolveApprovalRecordForState(params, "pending");
}
export function resolveResolvedApprovalRecord(params) {
    return resolveApprovalRecordForState(params, "resolved");
}
export function respondUnknownOrExpiredApproval(respond) {
    respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown or expired approval id", {
        details: APPROVAL_NOT_FOUND_DETAILS,
    }));
}
export function respondPendingApprovalLookupError(params) {
    if (params.response === "missing") {
        respondUnknownOrExpiredApproval(params.respond);
        return;
    }
    params.respond(false, undefined, errorShape(params.response.code, params.response.message));
}
