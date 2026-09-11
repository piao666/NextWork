import { emitTrustedMessageAuditEvent, hasTrustedMessageAuditListeners, } from "../../audit/message-audit-events.js";
import { normalizeSessionPeerId, parseSessionDeliveryRoute, } from "../../sessions/session-key-utils.js";
import { resolveTargetPrefixedChannel, stripOutboundTargetKindPrefix, stripTargetProviderPrefix, } from "./channel-target-prefix.js";
import { countPhysicalOutboundSends, } from "./deliver-types.js";
function outboundQueueAuditSourceId(queueId, payloadIndex, lifecycle) {
    const terminalId = `message:outbound:queue:${queueId}:payload:${payloadIndex}`;
    return lifecycle ? `${terminalId}:${lifecycle}` : terminalId;
}
function outcomesByPayload(outcomes) {
    const indexed = new Map();
    for (const outcome of outcomes) {
        const history = indexed.get(outcome.index) ?? [];
        history.push(outcome);
        indexed.set(outcome.index, history);
    }
    return indexed;
}
function sentResults(history) {
    const sent = history.findLast((outcome) => outcome.status === "sent");
    return sent?.results ?? [];
}
function projectRecordedOutboundAuditTerminal(history) {
    // A missing adapter identity leaves the whole payload history uncertain,
    // even if a later retry reports another terminal outcome.
    if (history.some((outcome) => outcome.status === "suppressed" && outcome.reason === "adapter_returned_no_identity")) {
        return { outcome: "unknown", failureStage: "platform_send" };
    }
    const latest = history.at(-1);
    if (latest?.status === "sent") {
        return {
            outcome: "sent",
            results: latest.results,
            ...(latest.deliveryKind ? { deliveryKind: latest.deliveryKind } : {}),
        };
    }
    if (latest?.status === "suppressed") {
        if (latest.reason === "adapter_returned_no_identity") {
            return { outcome: "unknown", failureStage: "platform_send" };
        }
        return {
            outcome: "suppressed",
            reasonCode: latest.reason === "adapter_returned_no_send" ? "no_visible_payload" : latest.reason,
        };
    }
    return undefined;
}
export function completedOutboundAuditTerminals(params) {
    const indexed = outcomesByPayload(params.payloadOutcomes);
    return Array.from({ length: params.payloadCount }, (_, payloadIndex) => {
        const history = indexed.get(payloadIndex) ?? [];
        const recordedTerminal = projectRecordedOutboundAuditTerminal(history);
        if (recordedTerminal) {
            return { payloadIndex, terminal: recordedTerminal };
        }
        // Core delivery reports every original payload, including normalization
        // suppressions. The single-payload fallback supports legacy recovery senders.
        if (params.payloadCount === 1 && params.results.length > 0) {
            return { payloadIndex, terminal: { outcome: "sent", results: params.results } };
        }
        return {
            payloadIndex,
            terminal: { outcome: "suppressed", reasonCode: "no_visible_payload" },
        };
    });
}
export function failedOutboundAuditTerminals(params) {
    const indexed = outcomesByPayload(params.payloadOutcomes);
    return Array.from({ length: params.payloadCount }, (_, payloadIndex) => {
        const history = indexed.get(payloadIndex) ?? [];
        const recordedTerminal = projectRecordedOutboundAuditTerminal(history);
        if (recordedTerminal) {
            return { payloadIndex, terminal: recordedTerminal };
        }
        const latest = history.at(-1);
        const failedResults = latest?.status === "failed" ? (latest.results ?? []) : [];
        const payloadResults = failedResults.length > 0 ? failedResults : sentResults(history);
        const fallbackResults = params.payloadCount === 1 ? params.results : [];
        const results = payloadResults.length > 0 ? payloadResults : fallbackResults;
        return {
            payloadIndex,
            terminal: {
                outcome: "failed",
                failureStage: latest?.status === "failed" ? latest.stage : params.failureStage,
                results,
                sentBeforeError: results.length > 0 || (latest?.status === "failed" && latest.sentBeforeError),
                ...(latest?.status === "failed" && latest.deliveryKind
                    ? { deliveryKind: latest.deliveryKind }
                    : {}),
            },
        };
    });
}
export function uniformOutboundAuditTerminals(payloadCount, terminal) {
    return Array.from({ length: payloadCount }, (_, payloadIndex) => ({ payloadIndex, terminal }));
}
// Canonical target-kind prefixes (see channel-target-prefix.ts) mapped to the
// session-route kinds they may prove. An explicit target kind is a destination
// fact: "group:123" must never validate a direct:123 route, or direct mode
// over-collects. Provider/channel prefixes carry no kind information.
const TARGET_KIND_TO_ROUTE_KINDS = {
    channel: ["channel"],
    conversation: ["channel"],
    thread: ["channel"],
    group: ["group"],
    room: ["group"],
    direct: ["direct", "dm"],
    dm: ["direct", "dm"],
    user: ["direct", "dm"],
};
const TARGET_PREFIX_RE = /^\s*([a-z][a-z0-9_-]*):/i;
function resolveOutboundTargetFacts(context) {
    const channel = context.channel.toLowerCase();
    const aliasChannel = resolveTargetPrefixedChannel(context.to);
    const targetPrefix = TARGET_PREFIX_RE.exec(context.to)?.[1];
    const providerPrefixes = aliasChannel === channel
        ? [context.channel, targetPrefix ?? context.channel]
        : [context.channel];
    const withoutProvider = stripTargetProviderPrefix(context.to, ...providerPrefixes);
    const kindPrefix = TARGET_PREFIX_RE.exec(withoutProvider)?.[1]?.toLowerCase();
    const allowedRouteKinds = kindPrefix ? TARGET_KIND_TO_ROUTE_KINDS[kindPrefix] : undefined;
    const conversationId = stripOutboundTargetKindPrefix(withoutProvider, Object.keys(TARGET_KIND_TO_ROUTE_KINDS));
    return { conversationId, withoutProvider, allowedRouteKinds };
}
/** True when a parsed session route provably names this delivery's destination. */
function routeNamesDestination(route, context) {
    if (!route || route.channel !== context.channel.toLowerCase()) {
        return false;
    }
    // Provider aliases and kind prefixes are routing syntax, not platform ids.
    // Keep this shared with audit correlation so both decisions peel the same layers.
    const { conversationId, withoutProvider, allowedRouteKinds } = resolveOutboundTargetFacts(context);
    if (allowedRouteKinds && !allowedRouteKinds.includes(route.peerKind)) {
        return false;
    }
    const candidates = [context.to, withoutProvider, conversationId];
    return candidates.some((candidate) => {
        const normalized = normalizeSessionPeerId({
            channel: route.channel,
            peerKind: route.peerKind,
            peerId: candidate,
        });
        return normalized !== "" && normalized.toLowerCase() === route.peerId.toLowerCase();
    });
}
// Privacy gate: a false "direct" over-collects under audit.messages="direct",
// so "direct" requires destination proof (caller-declared kind or a session
// route that names this exact channel+peer). Weaker origin/policy signals may
// only classify away from collection ("group"), never toward "direct".
function resolveConversationKind(context) {
    if (context.session?.conversationKind) {
        // Declared destination facts only; see OutboundSessionContext.conversationKind.
        return context.session.conversationKind;
    }
    const routeCandidates = [
        context.session?.policyKey,
        context.session?.key,
        context.mirror?.sessionKey,
    ];
    for (const candidate of routeCandidates) {
        const route = parseSessionDeliveryRoute(candidate);
        if (routeNamesDestination(route, context)) {
            return route.peerKind === "dm" || route.peerKind === "direct" ? "direct" : route.peerKind;
        }
    }
    if (context.session?.conversationType === "group" || context.mirror?.isGroup === true) {
        return "group";
    }
    return "unknown";
}
function firstIdentifier(...values) {
    for (const value of values) {
        const normalized = value?.trim();
        // "unknown"/"suppressed" are adapter sentinel messageIds, not platform
        // identifiers; treating them as real ids would pseudonymize a constant
        // and corrupt correlation refs.
        if (normalized && normalized !== "unknown" && normalized !== "suppressed") {
            return normalized;
        }
    }
    return undefined;
}
function resolveResultIdentifiers(context, results) {
    const last = results.at(-1);
    const conversationId = firstIdentifier(last?.target?.id, last?.toJid) ??
        resolveOutboundTargetFacts(context).conversationId;
    const messageId = firstIdentifier(last?.messageId, last?.receipt?.primaryPlatformMessageId, last?.receipt?.platformMessageIds.at(-1));
    return {
        ...(conversationId ? { conversationId } : {}),
        ...(messageId ? { messageId } : {}),
    };
}
/**
 * Emits only after the owning lifecycle has made the delivery terminal.
 * Queue retries share one source id, so recovery cannot duplicate the final row.
 */
function emitOutboundAuditTerminal(params) {
    try {
        const { context, terminal } = params;
        const results = terminal.results ?? [];
        const agentId = context.session?.agentId ?? context.mirror?.agentId;
        const identifiers = resolveResultIdentifiers(context, results);
        const sentBeforeError = (terminal.outcome === "failed" || terminal.outcome === "unknown") &&
            terminal.sentBeforeError === true;
        const terminalFields = terminal.outcome === "sent"
            ? {
                status: "succeeded",
                outcome: "sent",
                ...(terminal.deliveryKind ? { deliveryKind: terminal.deliveryKind } : {}),
            }
            : terminal.outcome === "suppressed"
                ? {
                    status: "blocked",
                    outcome: "suppressed",
                    reasonCode: terminal.reasonCode,
                }
                : terminal.outcome === "unknown"
                    ? {
                        status: "unknown",
                        outcome: "unknown",
                        failureStage: terminal.failureStage,
                    }
                    : {
                        status: "failed",
                        outcome: "failed",
                        errorCode: results.length > 0 || sentBeforeError
                            ? "message_delivery_partial_failure"
                            : "message_delivery_failed",
                        failureStage: terminal.failureStage,
                        ...(terminal.deliveryKind ? { deliveryKind: terminal.deliveryKind } : {}),
                    };
        emitTrustedMessageAuditEvent({
            ...(params.sourceId ? { sourceId: params.sourceId } : {}),
            kind: "message",
            action: "message.outbound.finished",
            occurredAt: Date.now(),
            ...terminalFields,
            actorType: agentId ? "agent" : "system",
            actorId: agentId ?? "gateway",
            ...(agentId ? { agentId } : {}),
            ...((context.runId ?? context.preparedBatch?.runId ?? context.replyPayloadSendingHook?.runId)
                ? {
                    runId: context.runId ??
                        context.preparedBatch?.runId ??
                        context.replyPayloadSendingHook?.runId,
                }
                : {}),
            ...(context.preparedBatch?.executionIdentityToken
                ? { executionIdentityToken: context.preparedBatch.executionIdentityToken }
                : {}),
            direction: "outbound",
            channel: context.channel,
            conversationKind: resolveConversationKind(context),
            durationMs: Math.max(0, Date.now() - params.startedAt),
            resultCount: countPhysicalOutboundSends(results),
            ...(context.accountId ? { accountId: context.accountId } : {}),
            targetId: context.to,
            ...identifiers,
        });
    }
    catch {
        // Audit observers cannot alter delivery or queue semantics.
    }
}
/** Emits a replay-safe owner-native receipt after the queue transition commits. */
export function emitOutboundAuditLifecycle(params) {
    if (!hasTrustedMessageAuditListeners()) {
        return;
    }
    const payloadCount = params.context.preparedBatch?.sourcePayloadCount ?? 1;
    const payloadIndexes = params.payloadIndexes ?? Array.from({ length: payloadCount }, (_, i) => i);
    try {
        for (const payloadIndex of payloadIndexes) {
            if (!Number.isSafeInteger(payloadIndex) || payloadIndex < 0 || payloadIndex >= payloadCount) {
                continue;
            }
            const agentId = params.context.session?.agentId ?? params.context.mirror?.agentId;
            const common = {
                sourceId: outboundQueueAuditSourceId(params.queueId, payloadIndex, params.outcome),
                occurredAt: Date.now(),
                status: "started",
                actorType: agentId ? "agent" : "system",
                actorId: agentId ?? "gateway",
                ...(agentId ? { agentId } : {}),
                ...((params.context.runId ?? params.context.preparedBatch?.runId)
                    ? { runId: params.context.runId ?? params.context.preparedBatch?.runId }
                    : {}),
                ...(params.context.preparedBatch?.executionIdentityToken
                    ? { executionIdentityToken: params.context.preparedBatch.executionIdentityToken }
                    : {}),
                direction: "outbound",
                channel: params.context.channel,
                conversationKind: resolveConversationKind(params.context),
                durationMs: Math.max(0, Date.now() - params.startedAt),
                resultCount: 0,
                ...(params.context.accountId ? { accountId: params.context.accountId } : {}),
                targetId: params.context.to,
            };
            if (params.outcome === "queued") {
                emitTrustedMessageAuditEvent({
                    ...common,
                    kind: "message",
                    action: "message.outbound.queued",
                    outcome: "queued",
                });
            }
            else {
                emitTrustedMessageAuditEvent({
                    ...common,
                    kind: "message",
                    action: "message.outbound.platform-started",
                    outcome: "platform_started",
                });
            }
        }
    }
    catch {
        // Audit observers cannot alter delivery or queue semantics.
    }
}
/** Emits only after the owning lifecycle has made each logical payload terminal. */
export function emitOutboundAuditTerminals(params) {
    if (!hasTrustedMessageAuditListeners()) {
        return;
    }
    let terminals;
    try {
        terminals = typeof params.terminals === "function" ? params.terminals() : params.terminals;
    }
    catch {
        return;
    }
    for (const indexed of terminals) {
        emitOutboundAuditTerminal({
            context: params.context,
            terminal: indexed.terminal,
            startedAt: params.startedAt,
            payloadIndex: indexed.payloadIndex,
            ...(params.queueId
                ? { sourceId: outboundQueueAuditSourceId(params.queueId, indexed.payloadIndex) }
                : {}),
        });
    }
}
