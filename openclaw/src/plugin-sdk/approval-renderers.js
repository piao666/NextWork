// Approval renderer helpers convert approval request data into channel-safe display text.
import { normalizeOptionalString } from "../../packages/normalization-core/src/string-coerce.js";
import { buildApprovalButtonPresentation, buildTypedApprovalPresentation, } from "../infra/exec-approval-reply.js";
import { resolveCanonicalPluginApprovalRequestAllowedDecisions } from "../infra/plugin-approval-canonical-decisions.js";
import { buildPluginApprovalRequestMessage, buildPluginApprovalResolvedMessage, resolvePluginApprovalRequestAllowedDecisions, } from "../infra/plugin-approvals.js";
const DEFAULT_ALLOWED_DECISIONS = ["allow-once", "allow-always", "deny"];
/** Build a shipped command-backed approval payload. */
export function buildApprovalPendingReplyPayload(params) {
    // Keep defaults aligned with the generic approval command UI when callers do
    // not provide request-scoped decision restrictions.
    const allowedDecisions = params.allowedDecisions ?? DEFAULT_ALLOWED_DECISIONS;
    return {
        text: params.text,
        presentation: buildApprovalButtonPresentation({
            approvalId: params.approvalId,
            allowedDecisions,
        }),
        channelData: {
            execApproval: {
                approvalId: params.approvalId,
                approvalSlug: params.approvalSlug,
                approvalKind: params.approvalKind ?? "exec",
                agentId: normalizeOptionalString(params.agentId),
                allowedDecisions,
                sessionKey: normalizeOptionalString(params.sessionKey),
                state: "pending",
            },
            ...params.channelData,
        },
    };
}
/** Build a pending approval payload with canonical typed decision actions. */
export function buildTypedApprovalPendingReplyPayload(params) {
    const payload = buildApprovalPendingReplyPayload(params);
    return {
        ...payload,
        presentation: buildTypedApprovalPresentation({
            approvalId: params.approvalId,
            approvalKind: params.approvalKind,
            allowedDecisions: params.allowedDecisions ?? DEFAULT_ALLOWED_DECISIONS,
        }),
    };
}
/** Build a resolved approval reply payload with approval metadata but no controls. */
export function buildApprovalResolvedReplyPayload(params) {
    return {
        text: params.text,
        channelData: {
            execApproval: {
                approvalId: params.approvalId,
                approvalSlug: params.approvalSlug,
                state: "resolved",
            },
            ...params.channelData,
        },
    };
}
/** Build pending plugin approval copy and metadata from a plugin approval request. */
export function buildPluginApprovalPendingReplyPayload(params) {
    return buildApprovalPendingReplyPayload({
        approvalKind: "plugin",
        approvalId: params.request.id,
        approvalSlug: params.approvalSlug ?? params.request.id.slice(0, 8),
        text: params.text ?? buildPluginApprovalRequestMessage(params.request, params.nowMs),
        allowedDecisions: params.allowedDecisions ??
            resolvePluginApprovalRequestAllowedDecisions(params.request.request),
        channelData: params.channelData,
    });
}
/** Build a plugin approval prompt with canonical typed decision actions. */
export function buildTypedPluginApprovalPendingReplyPayload(params) {
    return buildTypedApprovalPendingReplyPayload({
        approvalKind: "plugin",
        approvalId: params.request.id,
        approvalSlug: params.approvalSlug ?? params.request.id.slice(0, 8),
        text: params.text ?? buildPluginApprovalRequestMessage(params.request, params.nowMs),
        allowedDecisions: resolveCanonicalPluginApprovalRequestAllowedDecisions({
            allowedDecisions: params.allowedDecisions ?? params.request.request.allowedDecisions,
        }),
        channelData: params.channelData,
    });
}
/** Build resolved plugin approval copy and metadata from a plugin approval event. */
export function buildPluginApprovalResolvedReplyPayload(params) {
    return buildApprovalResolvedReplyPayload({
        approvalId: params.resolved.id,
        approvalSlug: params.approvalSlug ?? params.resolved.id.slice(0, 8),
        text: params.text ?? buildPluginApprovalResolvedMessage(params.resolved),
        channelData: params.channelData,
    });
}
