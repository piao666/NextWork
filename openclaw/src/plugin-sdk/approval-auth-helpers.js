// Approval auth helpers resolve actor and channel identity for approval requests.
import { normalizeOptionalString } from "../../packages/normalization-core/src/string-coerce.js";
import { resolveApprovalApprovers } from "./approval-approvers.js";
const IMPLICIT_SAME_CHAT_APPROVAL_AUTHORIZATION = Symbol("openclaw.implicitSameChatApprovalAuthorization");
/**
 * Marks an authorization result as the implicit same-chat fallback used when a
 * channel has no configured approver allowlist.
 */
export function markImplicitSameChatApprovalAuthorization(
/** Authorization result to tag as the empty-approver same-chat fallback. */
result) {
    // Keep this non-enumerable to avoid changing auth payload shape.
    // Consumers must pass the same object reference to
    // `isImplicitSameChatApprovalAuthorization`; spread/Object.assign/JSON clones
    // drop this marker.
    Object.defineProperty(result, IMPLICIT_SAME_CHAT_APPROVAL_AUTHORIZATION, {
        value: true,
        enumerable: false,
    });
    return result;
}
/**
 * Checks whether an authorization result came from the implicit same-chat
 * fallback instead of an explicitly configured approver allowlist.
 */
export function isImplicitSameChatApprovalAuthorization(
/** Authorization result returned by approval auth helpers. */
result) {
    return Boolean(result &&
        result[IMPLICIT_SAME_CHAT_APPROVAL_AUTHORIZATION]);
}
/**
 * Builds the approval authorization adapter shared by channels that resolve
 * approvers from account-scoped config.
 */
export function createResolvedApproverActionAuthAdapter(params) {
    const normalizeSenderId = params.normalizeSenderId ?? normalizeOptionalString;
    return {
        authorizeActorAction({ cfg, accountId, senderId, approvalKind, }) {
            const approvers = params.resolveApprovers({ cfg, accountId });
            if (approvers.length === 0) {
                // Empty approver sets are implicit same-chat fallback, not explicit approver bypass.
                return markImplicitSameChatApprovalAuthorization({ authorized: true });
            }
            const normalizedSenderId = senderId ? normalizeSenderId(senderId) : undefined;
            if (normalizedSenderId && approvers.includes(normalizedSenderId)) {
                return { authorized: true };
            }
            return {
                authorized: false,
                reason: `❌ You are not authorized to approve ${approvalKind} requests on ${params.channelLabel}.`,
            };
        },
    };
}
// Builds account-scoped approver resolution, sender checks, and action auth.
export function createChannelApprovalAuth(params) {
    const normalizeSenderId = params.normalizeSenderId ?? ((value) => params.normalizeApprover(value));
    const resolveApprovers = (context) => {
        const inputs = params.resolveInputs(context);
        return resolveApprovalApprovers({
            ...inputs,
            normalizeApprover: params.normalizeApprover,
            normalizeDefaultTo: params.normalizeDefaultTo,
        });
    };
    const isAuthorizedSender = (context) => {
        const inputs = params.resolveInputs(context);
        const approvers = resolveApprovalApprovers({
            ...inputs,
            normalizeApprover: params.normalizeApprover,
            normalizeDefaultTo: params.normalizeDefaultTo,
        });
        const senderId = context.senderId ? normalizeSenderId(context.senderId) : undefined;
        if (params.isWildcardAuthorized?.({ purpose: "sender", senderId, inputs, approvers }) === true) {
            return true;
        }
        return Boolean(senderId && approvers.includes(senderId));
    };
    return {
        resolveApprovers,
        isAuthorizedSender,
        approvalAuth: {
            authorizeActorAction(input) {
                const inputs = params.resolveInputs(input);
                const approvers = resolveApprovalApprovers({
                    ...inputs,
                    normalizeApprover: params.normalizeApprover,
                    normalizeDefaultTo: params.normalizeDefaultTo,
                });
                const senderId = input.senderId ? normalizeSenderId(input.senderId) : undefined;
                if (params.isWildcardAuthorized?.({ purpose: "action", senderId, inputs, approvers }) === true) {
                    return { authorized: true };
                }
                if (approvers.length === 0) {
                    // Empty approver sets are implicit same-chat fallback, not explicit approver bypass.
                    return markImplicitSameChatApprovalAuthorization({ authorized: true });
                }
                if (senderId && approvers.includes(senderId)) {
                    return { authorized: true };
                }
                return {
                    authorized: false,
                    reason: `❌ You are not authorized to approve ${input.approvalKind} requests on ${params.channelLabel}.`,
                };
            },
        },
    };
}
