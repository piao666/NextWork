import { isWellFormedApprovalId } from "../../packages/gateway-protocol/src/schema/approvals.js";
import { findChatChannelLabel } from "../channels/ids.js";
import { withOperatorApprovalsGatewayClient } from "../gateway/operator-approvals-client.js";
import { isApprovalNotFoundError } from "./approval-errors.js";
import { getGatewayNativeApprovalRuntime } from "./approval-gateway-runtime-context.js";
export async function resolveApprovalOverGateway(params) {
    const approvalKind = params.approvalKind;
    const resolveMethod = params.resolveMethod;
    const canonicalKind = approvalKind === "exec" || approvalKind === "plugin" ? approvalKind : null;
    const legacyMethod = resolveMethod === "exec" || resolveMethod === "plugin" ? resolveMethod : null;
    const hasCanonicalKind = canonicalKind !== null;
    const hasLegacyMethod = legacyMethod !== null;
    const allowPluginFallback = params.allowPluginFallback;
    const gatewayRuntime = params.gatewayRuntime;
    if (approvalKind !== undefined) {
        if (!hasCanonicalKind || resolveMethod !== undefined || allowPluginFallback !== undefined) {
            throw new Error("canonical approval resolution requires exactly one valid owner kind");
        }
    }
    else if ((resolveMethod !== undefined && !hasLegacyMethod) ||
        (allowPluginFallback !== undefined && typeof allowPluginFallback !== "boolean") ||
        gatewayRuntime !== undefined) {
        throw new Error("legacy approval resolution requires valid routing options");
    }
    if (params.decision !== "allow-once" &&
        params.decision !== "allow-always" &&
        params.decision !== "deny") {
        throw new Error("approval resolution requires a valid decision");
    }
    const approvalId = params.approvalId;
    if (typeof approvalId !== "string" || !isWellFormedApprovalId(approvalId)) {
        throw new Error("approval resolution requires an approval id");
    }
    const senderId = params.senderId?.trim();
    const channel = params.channel?.trim();
    const accountId = params.accountId?.trim();
    const hasReviewerIdentity = Boolean(channel || accountId || senderId);
    if (hasReviewerIdentity && (!channel || !accountId || !senderId)) {
        throw new Error("channel approval resolution requires channel, account, and sender identity");
    }
    const reviewer = channel && accountId && senderId ? { channel, accountId, senderId } : undefined;
    // Channel manifests own operator-facing labels; using their generated metadata
    // keeps approval clients aligned without importing plugin runtime or hardcoding ids.
    const channelLabel = channel ? (findChatChannelLabel(channel) ?? channel) : undefined;
    const clientDisplayName = params.clientDisplayName ??
        (channelLabel
            ? `${channelLabel} approval (${senderId ?? "unknown"})`
            : `Approval (${senderId ?? "unknown"})`);
    const canonicalGatewayRuntime = params
        .gatewayRuntime;
    if (canonicalGatewayRuntime && canonicalKind) {
        return await canonicalGatewayRuntime.request("approval.resolve", {
            id: approvalId,
            kind: canonicalKind,
            decision: params.decision,
            ...(reviewer ? { reviewer } : {}),
        }, { clientDisplayName });
    }
    const requestWithClient = async (gatewayClient) => {
        if (hasCanonicalKind) {
            const resolveParams = {
                id: approvalId,
                kind: canonicalKind,
                decision: params.decision,
                ...(reviewer ? { reviewer } : {}),
            };
            return await gatewayClient.request("approval.resolve", resolveParams);
        }
        const requestLegacyResolve = async (method) => {
            await gatewayClient.request(method, {
                id: approvalId,
                decision: params.decision,
                ...(reviewer ? { reviewer } : {}),
            });
        };
        if (legacyMethod === "plugin" || (!legacyMethod && approvalId.startsWith("plugin:"))) {
            await requestLegacyResolve("plugin.approval.resolve");
            return undefined;
        }
        try {
            await requestLegacyResolve("exec.approval.resolve");
        }
        catch (error) {
            if (allowPluginFallback !== true || !isApprovalNotFoundError(error)) {
                throw error;
            }
            await requestLegacyResolve("plugin.approval.resolve");
        }
        return undefined;
    };
    const scopedGatewayRuntime = getGatewayNativeApprovalRuntime();
    const result = scopedGatewayRuntime
        ? await requestWithClient({
            request: async (method, requestParams) => await scopedGatewayRuntime.request(method, requestParams, { clientDisplayName }),
        })
        : await withOperatorApprovalsGatewayClient({
            config: params.cfg,
            gatewayUrl: params.gatewayUrl,
            clientDisplayName,
        }, requestWithClient);
    return hasCanonicalKind ? result : undefined;
}
