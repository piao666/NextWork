// Approval shared helpers normalize pending exec/plugin approval lookups,
// decision payloads, turn-source routing, and gateway error responses.
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { hasApprovalTurnSourceRoute } from "../../infra/approval-turn-source.js";
import { prepareApprovalChannelCustody } from "../approval-channel-custody.js";
import { isApprovalRecordVisibleToClient, normalizeApprovalIdentities, resolvePendingApprovalRecord, resolveResolvedApprovalRecord, respondPendingApprovalLookupError, respondUnknownOrExpiredApproval, } from "./approval-record-lookup.js";
import { buildWaitResponse } from "./approval-wait-response.js";
import { assertValidParams } from "./validation.js";
export { isApprovalRecordVisibleToClient, listVisiblePendingApprovalRequests, resolvePendingApprovalRecord, respondPendingApprovalLookupError, } from "./approval-record-lookup.js";
const APPROVAL_ALREADY_RESOLVED_DETAILS = {
    reason: "APPROVAL_ALREADY_RESOLVED",
};
function resolveRecordedApprovalDecision(record) {
    return record.decision ?? record.consumedDecision;
}
function isApprovalDecision(value) {
    return value === "allow-once" || value === "allow-always" || value === "deny";
}
/** Binds the current gateway client identity onto a newly-created approval record. */
export function bindApprovalRequesterMetadata(params) {
    params.record.requestedByConnId = params.client?.connId ?? null;
    params.record.requestedByDeviceId = params.client?.connect?.device?.id ?? null;
    params.record.requestedByClientId = params.client?.connect?.client?.id ?? null;
    params.record.requestedByDeviceTokenAuth = params.client?.isDeviceTokenAuth === true;
}
export function bindApprovalReviewerDeviceIds(params) {
    const deviceIds = normalizeApprovalIdentities(params.deviceIds);
    if (deviceIds.length > 0) {
        params.record.approvalReviewerDeviceIds = deviceIds;
    }
}
export function respondApprovalStorageUnavailable(params) {
    params.context.logGateway?.error?.(`approval ${params.operation} storage failure: ${String(params.error)}`);
    params.respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, `approval ${params.operation} unavailable`));
}
/** Registers an approval record and converts manager registration errors to gateway errors. */
export function registerPendingApprovalRecord(params) {
    try {
        return params.manager.register(params.record, params.timeoutMs);
    }
    catch (err) {
        respondApprovalStorageUnavailable({ ...params, operation: "request", error: err });
        return undefined;
    }
}
/** Builds the gateway event payload broadcast when an approval starts waiting. */
export function buildRequestedApprovalEvent(record, approvalKind) {
    return {
        ...(approvalKind ? { approvalKind } : {}),
        id: record.id,
        request: record.request,
        createdAtMs: record.createdAtMs,
        expiresAtMs: record.expiresAtMs,
    };
}
/** Validates approval resolve params and narrows the decision to the supported enum. */
export function resolveApprovalDecisionParams(params) {
    const rawParams = params.rawParams;
    if (!assertValidParams(rawParams, params.validate, params.methodName, params.respond)) {
        return null;
    }
    if (!isApprovalDecision(rawParams.decision)) {
        params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "invalid decision"));
        return null;
    }
    return {
        inputId: rawParams.id,
        decision: rawParams.decision,
        ...(rawParams.reviewer ? { reviewer: rawParams.reviewer } : {}),
    };
}
/** Resolves the approval clients that should receive request or resolution events. */
function resolveApprovalRequestRecipientConnIds(params) {
    return (params.context.getApprovalClientConnIds?.({
        approvalKind: params.approvalKind,
        excludeConnId: params.excludeConnId,
        record: params.record,
        filter: (client) => isApprovalRecordVisibleToClient({
            record: params.record,
            client,
        }),
    }) ?? null);
}
/** Sends a resolved approval only to clients authorized for its live binding. */
export function broadcastApprovalResolvedEvent(params) {
    const eventName = params.approvalKind === "system-agent"
        ? "openclaw.approval.resolved"
        : `${params.approvalKind}.approval.resolved`;
    const recipientConnIds = resolveApprovalRequestRecipientConnIds({
        approvalKind: params.approvalKind,
        context: params.context,
        record: params.record,
    });
    if (recipientConnIds) {
        params.context.broadcastToConnIds(eventName, params.event, recipientConnIds, {
            dropIfSlow: true,
        });
        return;
    }
    params.context.broadcast(eventName, params.event, { dropIfSlow: true });
}
export async function handleApprovalWaitDecision(params) {
    const id = normalizeOptionalString(params.inputId) ?? "";
    if (!id) {
        params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "id is required"));
        return;
    }
    const snapshot = params.manager.getSnapshot(id);
    if (!snapshot ||
        !isApprovalRecordVisibleToClient({
            record: snapshot,
            client: params.client ?? null,
            ...(params.cfg ? { cfg: params.cfg } : {}),
        })) {
        params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "approval expired or not found"));
        return;
    }
    const decisionPromise = params.manager.awaitDecision(id);
    if (!decisionPromise) {
        params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "approval expired or not found"));
        return;
    }
    const decision = params.manager.projectDecisionIfActive(id, await decisionPromise);
    const terminalSnapshot = params.manager.getSnapshot(id) ?? snapshot;
    const terminalReason = params.resolveTerminalReason?.(terminalSnapshot);
    params.respond(true, buildWaitResponse(id, decision, terminalSnapshot, terminalReason), undefined);
}
/** Broadcasts or routes a pending approval request, then responds after acceptance/decision. */
export async function handlePendingApprovalRequest(params) {
    // Delivery may outlive the normal resolved-record grace. Keep the executable
    // binding until the requester response and post-decision handoff finish.
    const releaseHandoff = params.manager.retainForHandoff(params.record.id);
    try {
        const suppressDelivery = params.suppressDelivery === true;
        // Cron/automation cards go only to connected approval surfaces (Control
        // UI, TUI): chat runtimes and turn-source routes would recreate the
        // per-occurrence spam #128031 removed, while an approval client can end
        // the recurrence with one allow-always (standing grant).
        const approvalClientsOnly = !suppressDelivery && params.deliverToApprovalClientsOnly === true;
        const approvalClientConnIds = suppressDelivery
            ? null
            : resolveApprovalRequestRecipientConnIds({
                approvalKind: params.approvalKind ?? "exec",
                context: params.context,
                record: params.record,
                excludeConnId: params.clientConnId,
            });
        if (!suppressDelivery) {
            if (approvalClientConnIds) {
                params.context.broadcastToConnIds(params.requestEventName, params.requestEvent, approvalClientConnIds, {
                    dropIfSlow: true,
                });
            }
            else {
                params.context.broadcast(params.requestEventName, params.requestEvent, {
                    dropIfSlow: true,
                });
            }
        }
        const internalApprovalSubscriberCount = suppressDelivery || approvalClientsOnly
            ? 0
            : (params.context.approvalEvents?.publishRequested(params.approvalKind ?? "exec", params.requestEvent) ?? 0);
        const hasApprovalClients = suppressDelivery
            ? false
            : approvalClientConnIds !== null
                ? approvalClientConnIds.size > 0 || internalApprovalSubscriberCount > 0
                : (params.context.hasExecApprovalClients?.(params.clientConnId) ?? false) ||
                    internalApprovalSubscriberCount > 0;
        const deliveredResult = suppressDelivery || approvalClientsOnly ? false : params.deliverRequest();
        const delivered = isPromiseLike(deliveredResult) ? await deliveredResult : deliveredResult;
        // A turn-source route can approve without an active approval client, so keep
        // the record alive when the originating channel/account can still receive it.
        const hasTurnSourceRoute = !suppressDelivery &&
            !approvalClientsOnly &&
            !hasApprovalClients &&
            !delivered &&
            hasApprovalTurnSourceRoute({
                turnSourceChannel: params.record.request.turnSourceChannel,
                turnSourceAccountId: params.record.request.turnSourceAccountId,
                approvalKind: params.approvalKind ?? "exec",
            });
        const deliveryRoute = delivered
            ? "forwarder"
            : hasApprovalClients
                ? "approval-client"
                : hasTurnSourceRoute
                    ? "turn-source"
                    : "none";
        const respondWithDecision = async (decision) => {
            let projectedDecision = params.manager.projectDecisionIfActive(params.record.id, decision);
            if (params.afterDecision) {
                try {
                    await params.afterDecision(projectedDecision, params.requestEvent);
                }
                catch (err) {
                    params.context.logGateway?.error?.(`${params.afterDecisionErrorLabel ?? "approval follow-up failed"}: ${String(err)}`);
                }
            }
            projectedDecision = params.manager.projectDecisionIfActive(params.record.id, projectedDecision);
            params.respond(true, {
                id: params.record.id,
                decision: projectedDecision,
                createdAtMs: params.record.createdAtMs,
                expiresAtMs: params.record.expiresAtMs,
            }, undefined);
        };
        if (params.requireDeliveryRoute !== false &&
            !params.keepPendingWithoutRoute &&
            !hasApprovalClients &&
            !hasTurnSourceRoute &&
            !delivered) {
            let noRouteWon;
            try {
                noRouteWon = params.manager.expire(params.record.id, "no-approval-route");
            }
            catch (err) {
                respondApprovalStorageUnavailable({ ...params, operation: "request", error: err });
                return;
            }
            if (!noRouteWon) {
                // Delivery can yield while another surface resolves the same approval.
                // Preserve that first answer instead of reporting a synthetic no-route timeout.
                await respondWithDecision(await params.decisionPromise);
                return;
            }
            params.respond(true, {
                id: params.record.id,
                decision: null,
                createdAtMs: params.record.createdAtMs,
                expiresAtMs: params.record.expiresAtMs,
            }, undefined);
            return;
        }
        if (params.twoPhase) {
            params.respond(true, {
                status: "accepted",
                id: params.record.id,
                // Agent-side timeouts use this to distinguish delivered prompts from
                // requests kept pending only because manual /approve routing may work.
                deliveryRoute,
                createdAtMs: params.record.createdAtMs,
                expiresAtMs: params.record.expiresAtMs,
            }, undefined);
        }
        await respondWithDecision(await params.decisionPromise);
    }
    finally {
        releaseHandoff?.();
    }
}
function respondRepeatedApprovalResolution(record, decision, respond) {
    // Identical retries are idempotent; a conflicting retry must never replace
    // or obscure the first durable operator decision.
    if (resolveRecordedApprovalDecision(record) === decision) {
        respond(true, { ok: true }, undefined);
        return;
    }
    respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "approval already resolved", {
        details: APPROVAL_ALREADY_RESOLVED_DETAILS,
    }));
}
/** Resolves a pending approval and broadcasts the final decision exactly once. */
export async function handleApprovalResolve(params) {
    const custody = params.reviewer
        ? prepareApprovalChannelCustody({
            cfg: params.context.getRuntimeConfig(),
            approvalKind: params.approvalKind,
            reviewer: params.reviewer,
        })
        : null;
    if (params.reviewer && !custody) {
        respondUnknownOrExpiredApproval(params.respond);
        return;
    }
    const recordFilter = custody
        ? (record) => custody.authorizes(record)
        : undefined;
    let resolved;
    try {
        resolved = resolvePendingApprovalRecord({
            manager: params.manager,
            inputId: params.inputId,
            client: params.client,
            exposeAmbiguousPrefixError: params.exposeAmbiguousPrefixError,
            recordFilter,
        });
    }
    catch (err) {
        respondApprovalStorageUnavailable({ ...params, operation: "resolve", error: err });
        return;
    }
    if (!resolved.ok) {
        let resolvedRepeat;
        try {
            resolvedRepeat = resolveResolvedApprovalRecord({
                manager: params.manager,
                inputId: params.inputId,
                client: params.client,
                exposeAmbiguousPrefixError: params.exposeAmbiguousPrefixError,
                recordFilter,
            });
        }
        catch (err) {
            respondApprovalStorageUnavailable({ ...params, operation: "resolve", error: err });
            return;
        }
        if (resolvedRepeat.ok) {
            respondRepeatedApprovalResolution(resolvedRepeat.snapshot, params.decision, params.respond);
            return;
        }
        respondPendingApprovalLookupError({ respond: params.respond, response: resolved.response });
        return;
    }
    const validationError = params.validateDecision?.(resolved.snapshot);
    if (validationError) {
        params.respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, validationError.message, validationError.details ? { details: validationError.details } : undefined));
        return;
    }
    const resolvedBy = params.client?.connect?.client?.displayName ?? params.client?.connect?.client?.id ?? null;
    const resolver = custody ? { kind: "channel", id: custody.resolverId } : undefined;
    let ok;
    try {
        ok = params.resolveRecord
            ? params.resolveRecord({
                approvalId: resolved.approvalId,
                decision: params.decision,
                resolvedBy,
                snapshot: resolved.snapshot,
                resolver,
            })
            : resolver
                ? params.manager.resolveDetailed(resolved.approvalId, params.decision, resolver, resolvedBy)
                    .outcome === "resolved"
                : params.manager.resolve(resolved.approvalId, params.decision, resolvedBy);
    }
    catch (err) {
        respondApprovalStorageUnavailable({ ...params, operation: "resolve", error: err });
        return;
    }
    if (!ok) {
        // A concurrent surface can win between the pending lookup and this
        // resolve; report the recorded conflict, not a missing approval.
        const raced = params.manager.getSnapshot(resolved.approvalId);
        if (raced && raced.resolvedAtMs !== undefined) {
            respondRepeatedApprovalResolution(raced, params.decision, params.respond);
            return;
        }
        respondUnknownOrExpiredApproval(params.respond);
        return;
    }
    const resolvedEvent = {
        id: resolved.approvalId,
        decision: params.decision,
        resolvedBy,
        ts: Date.now(),
        request: resolved.snapshot.request,
    };
    broadcastApprovalResolvedEvent({
        approvalKind: params.approvalKind,
        context: params.context,
        record: resolved.snapshot,
        event: resolvedEvent,
    });
    params.context.approvalEvents?.publishResolved(params.approvalKind, resolvedEvent);
    const followUps = [
        params.forwardResolved
            ? {
                run: params.forwardResolved,
                errorLabel: params.forwardResolvedErrorLabel ?? "approval resolve follow-up failed",
            }
            : null,
        ...(params.extraResolvedHandlers ?? []),
        params.context.approvalWebPushDelivery
            ? {
                run: params.context.approvalWebPushDelivery.handleResolved,
                errorLabel: `${params.approvalKind} approvals: Web Push resolve failed`,
            }
            : null,
    ].filter((entry) => Boolean(entry));
    // Resolution has already been recorded and broadcast; follow-up hooks are
    // best-effort so a plugin/channel forwarding failure cannot reopen it.
    for (const followUp of followUps) {
        try {
            await followUp.run(resolvedEvent);
        }
        catch (err) {
            params.context.logGateway?.error?.(`${followUp.errorLabel}: ${String(err)}`);
        }
    }
    params.respond(true, { ok: true }, undefined);
}
