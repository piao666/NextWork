import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { createChannelAdmissionDecisionReceipt, } from "./admission-decision-receipt.js";
import { finalizedContextScopeKey, INVALID_SCOPE_VALUE, ownDataValue, publicResultScopeKey, } from "./admission-evidence-scope-key.js";
import { readChannelIngressHostOwner } from "./ingress-host-owner.js";
const CHANNEL_ADMISSION_EVIDENCE_MAX_CONTRIBUTIONS = 16;
const CHANNEL_ADMISSION_EVIDENCE_MAX_AGE_MS = 30 * 24 * 60 * 60000;
const CHANNEL_ADMISSION_EVIDENCE_STATE_KEY = Symbol.for("openclaw.channelAdmissionEvidenceState");
const state = resolveGlobalSingleton(CHANNEL_ADMISSION_EVIDENCE_STATE_KEY, () => ({
    collectionEnabled: false,
    generation: 0,
    payloadByEvidence: new WeakMap(),
    resolutionByIngress: new WeakMap(),
    evidenceByPreparation: new WeakMap(),
    gatewayResolverByPreparation: new WeakMap(),
    evidenceByContext: new WeakMap(),
    gatewayResolverByContext: new WeakMap(),
    gatewayResolverConflictsByContext: new WeakSet(),
    scopeByContext: new WeakMap(),
    consumedEvidence: new WeakSet(),
    decisionSink: undefined,
}));
export function configureChannelAdmissionEvidenceCollection(enabled) {
    const generation = ++state.generation;
    state.collectionEnabled = enabled;
    return () => {
        if (state.generation === generation) {
            state.collectionEnabled = false;
            state.generation += 1;
        }
    };
}
export function configureChannelAdmissionDecisionSink(sink) {
    state.decisionSink = sink;
    return () => {
        if (state.decisionSink === sink) {
            state.decisionSink = undefined;
        }
    };
}
function mintChannelAdmissionEvidence(payload) {
    if (!state.collectionEnabled) {
        return undefined;
    }
    const evidence = Object.freeze({ kind: "channel-admission-evidence" });
    state.payloadByEvidence.set(evidence, Object.freeze({ ...payload, createdAt: Date.now(), generation: state.generation }));
    return evidence;
}
function scopedParticipantRef(params) {
    const channelId = params.channelId;
    const accountId = params.accountId || "default";
    const rawPrincipalRef = params.rawPrincipalRef == null ? "" : String(params.rawPrincipalRef);
    if (!channelId || !rawPrincipalRef) {
        return undefined;
    }
    // Preserve tuple boundaries: channel, account, and participant identifiers may
    // themselves contain colons or other separators.
    const scoped = JSON.stringify([channelId, accountId, rawPrincipalRef]);
    return scoped.length <= 4096 ? scoped : undefined;
}
function participantContribution(params) {
    const rawPrincipalRef = scopedParticipantRef(params);
    return Object.freeze(rawPrincipalRef
        ? { participant: Object.freeze({ state: "present", rawPrincipalRef }) }
        : { participant: Object.freeze({ state: "unknown" }) });
}
/** Brand an exact resolver object with its non-authoritative input binding. */
function snapshotContextBinding(value) {
    if (!value || typeof value !== "object") {
        return undefined;
    }
    const agentId = ownDataValue(value, "agentId");
    const sessionKey = ownDataValue(value, "sessionKey");
    const messageId = ownDataValue(value, "messageId");
    const nativeChannelId = ownDataValue(value, "nativeChannelId");
    const inboundEventKind = ownDataValue(value, "inboundEventKind");
    if (typeof agentId !== "string" ||
        typeof sessionKey !== "string" ||
        (messageId !== undefined && typeof messageId !== "string") ||
        (nativeChannelId !== undefined && typeof nativeChannelId !== "string") ||
        (inboundEventKind !== "user_request" && inboundEventKind !== "room_event")) {
        return undefined;
    }
    return Object.freeze({ agentId, sessionKey, messageId, nativeChannelId, inboundEventKind });
}
export function recordChannelIngressResolution(params) {
    const owner = readChannelIngressHostOwner(params.channelId);
    const activeOwner = owner?.isLive() === true ? owner : undefined;
    state.resolutionByIngress.set(params.result, Object.freeze({
        channelId: params.channelId,
        accountId: params.accountId,
        rawPrincipalRef: params.rawPrincipalRef,
        participantOutcomeAffecting: params.participantOutcomeAffecting,
        identifierAuthentication: params.identifierAuthentication,
        owner: activeOwner,
        ownerEpoch: activeOwner?.epoch,
        scope: Object.freeze({ conversation: Object.freeze({ ...params.scope.conversation }) }),
        contextBinding: snapshotContextBinding(params.scope.contextBinding),
        publicScopeKey: publicResultScopeKey(params.result),
        handoff: { consumed: false },
    }));
    return params.result;
}
function normalizeScopeId(value) {
    if (value === undefined || value === null) {
        return undefined;
    }
    return typeof value === "string" || typeof value === "number"
        ? String(value)
        : INVALID_SCOPE_VALUE;
}
function contextHandoffMatches(params) {
    const conversation = ownDataValue(params.contextParams, "conversation");
    const route = ownDataValue(params.contextParams, "route");
    const reply = ownDataValue(params.contextParams, "reply");
    const message = ownDataValue(params.contextParams, "message");
    if (!conversation ||
        typeof conversation !== "object" ||
        !route ||
        typeof route !== "object" ||
        !reply ||
        typeof reply !== "object" ||
        !message ||
        typeof message !== "object") {
        return false;
    }
    const expected = params.binding.scope?.conversation;
    const expectedContext = params.binding.contextBinding;
    if (!expected || !expectedContext) {
        return false;
    }
    const routeAccountId = ownDataValue(route, "accountId");
    const effectiveAccountId = routeAccountId === undefined ? params.accountId : normalizeScopeId(routeAccountId);
    const conversationKind = ownDataValue(conversation, "kind");
    const conversationId = normalizeScopeId(ownDataValue(conversation, "id"));
    const conversationParentId = normalizeScopeId(ownDataValue(conversation, "parentId"));
    const conversationThreadId = normalizeScopeId(ownDataValue(conversation, "threadId"));
    const replyThreadId = normalizeScopeId(ownDataValue(reply, "messageThreadId"));
    const replyParentId = normalizeScopeId(ownDataValue(reply, "threadParentId"));
    const nativeConversationId = normalizeScopeId(ownDataValue(conversation, "nativeChannelId"));
    const nativeReplyId = normalizeScopeId(ownDataValue(reply, "nativeChannelId"));
    const routeAgentId = normalizeScopeId(ownDataValue(route, "agentId"));
    const dispatchSessionKey = normalizeScopeId(ownDataValue(route, "dispatchSessionKey"));
    const routeSessionKey = normalizeScopeId(ownDataValue(route, "routeSessionKey"));
    const inboundEventKindValue = ownDataValue(message, "inboundEventKind");
    const inboundEventKind = inboundEventKindValue === undefined || inboundEventKindValue === null
        ? "user_request"
        : normalizeScopeId(inboundEventKindValue);
    const values = [
        effectiveAccountId,
        conversationId,
        conversationParentId,
        conversationThreadId,
        replyThreadId,
        replyParentId,
        nativeConversationId,
        nativeReplyId,
        routeAgentId,
        dispatchSessionKey,
        routeSessionKey,
        inboundEventKind,
    ];
    if (values.includes(INVALID_SCOPE_VALUE)) {
        return false;
    }
    const nativeId = nativeReplyId ?? nativeConversationId;
    if ((expectedContext.nativeChannelId !== undefined &&
        nativeId !== expectedContext.nativeChannelId) ||
        (expectedContext.nativeChannelId === undefined &&
            typeof nativeId === "string" &&
            ![expected.id, expected.parentId, expected.threadId].includes(nativeId))) {
        return false;
    }
    if ((replyThreadId !== undefined &&
        conversationThreadId !== undefined &&
        replyThreadId !== conversationThreadId) ||
        (replyParentId !== undefined &&
            conversationParentId !== undefined &&
            replyParentId !== conversationParentId) ||
        (nativeReplyId !== undefined &&
            nativeConversationId !== undefined &&
            nativeReplyId !== nativeConversationId)) {
        return false;
    }
    return (scopedParticipantRef(params.binding) ===
        scopedParticipantRef({
            channelId: params.channelId,
            accountId: effectiveAccountId,
            rawPrincipalRef: params.rawPrincipalRef,
        }) &&
        conversationKind === expected.kind &&
        conversationId === expected.id &&
        (replyParentId ?? conversationParentId) === expected.parentId &&
        (replyThreadId ?? conversationThreadId) === expected.threadId &&
        routeAgentId === expectedContext.agentId &&
        (dispatchSessionKey ?? routeSessionKey) === expectedContext.sessionKey &&
        inboundEventKind === expectedContext.inboundEventKind);
}
function unknownChannelAdmissionEvidence() {
    return mintChannelAdmissionEvidence({
        kind: "leaf",
        contribution: Object.freeze({ participant: { state: "unknown" } }),
    });
}
/** Consume and validate the exact resolver-to-context handoff before context construction. */
export function prepareHostChannelContextAdmissionEvidence(params) {
    const preparation = Object.freeze({ kind: "prepared-channel-admission-evidence" });
    if (params.ingress === "unsupported") {
        state.evidenceByPreparation.set(preparation, mintChannelAdmissionEvidence({
            kind: "leaf",
            contribution: Object.freeze({ participant: { state: "unsupported" } }),
        }));
        return preparation;
    }
    const results = params.ingress === undefined
        ? []
        : Array.isArray(params.ingress)
            ? params.ingress
            : [params.ingress];
    const seen = new Set();
    const validBindings = [];
    let valid = results.length > 0 && results.length <= CHANNEL_ADMISSION_EVIDENCE_MAX_CONTRIBUTIONS;
    for (const result of results) {
        const binding = state.resolutionByIngress.get(result);
        const firstUse = binding !== undefined && !binding.handoff.consumed && !seen.has(result);
        if (binding && !binding.handoff.consumed) {
            // Consume before validation and before the ordinary context builder runs.
            binding.handoff.consumed = true;
        }
        seen.add(result);
        const ownerMatches = params.owner !== undefined &&
            binding?.owner === params.owner &&
            binding.ownerEpoch === params.owner.epoch &&
            readChannelIngressHostOwner(params.channelId) === params.owner &&
            params.owner.isLive();
        const resultIngress = ownDataValue(result, "ingress");
        const resultMatches = binding?.publicScopeKey !== undefined &&
            publicResultScopeKey(result) === binding.publicScopeKey &&
            resultIngress !== null &&
            typeof resultIngress === "object" &&
            ownDataValue(resultIngress, "admission") === "dispatch";
        const contextMatches = binding !== undefined && contextHandoffMatches({ ...params, binding });
        if (!firstUse || !ownerMatches || !resultMatches || !contextMatches || !binding) {
            valid = false;
        }
        else {
            validBindings.push(binding);
        }
    }
    const contextMessageId = normalizeScopeId(ownDataValue(params.contextParams, "messageId"));
    const finalMessageId = validBindings.at(-1)?.contextBinding?.messageId;
    if (contextMessageId === INVALID_SCOPE_VALUE ||
        (finalMessageId !== undefined && contextMessageId !== finalMessageId)) {
        valid = false;
    }
    const sources = valid
        ? validBindings.map((binding) => {
            const contribution = participantContribution(binding);
            return mintChannelAdmissionEvidence({
                kind: "leaf",
                contribution: Object.freeze({
                    ...contribution,
                    decision: Object.freeze({
                        participantAware: contribution.participant.state === "present",
                        outcomeAffecting: binding.participantOutcomeAffecting,
                        identifierAuthentication: binding.identifierAuthentication,
                    }),
                }),
            });
        })
        : [];
    state.evidenceByPreparation.set(preparation, valid ? combineChannelAdmissionEvidence(sources) : unknownChannelAdmissionEvidence());
    if (valid && params.owner?.resolveGatewayContext) {
        state.gatewayResolverByPreparation.set(preparation, params.owner.resolveGatewayContext);
    }
    return preparation;
}
/** Attach one prepared private carrier to the exact finalized context scope. */
export function bindHostChannelContextAdmissionEvidence(params) {
    const preparedEvidence = state.evidenceByPreparation.get(params.preparation);
    const gatewayContextResolver = state.gatewayResolverByPreparation.get(params.preparation);
    state.evidenceByPreparation.delete(params.preparation);
    state.gatewayResolverByPreparation.delete(params.preparation);
    const scopeKey = finalizedContextScopeKey(params.context);
    if (gatewayContextResolver && scopeKey !== undefined) {
        state.gatewayResolverByContext.set(params.context, gatewayContextResolver);
        state.scopeByContext.set(params.context, scopeKey);
    }
    if (!state.collectionEnabled) {
        return;
    }
    const evidence = preparedEvidence && scopeKey !== undefined
        ? preparedEvidence
        : unknownChannelAdmissionEvidence();
    if (evidence) {
        state.evidenceByContext.set(params.context, evidence);
        if (scopeKey !== undefined) {
            state.scopeByContext.set(params.context, scopeKey);
        }
    }
}
export function readChannelContextAdmissionEvidence(context) {
    return state.evidenceByContext.get(context);
}
export function readChannelContextGatewayContextResolver(context) {
    return state.gatewayResolverByContext.get(context);
}
/** Preserve private evidence when an owner intentionally replaces a finalized context object. */
export function copyChannelParticipantAdmissionEvidence(source, target) {
    const evidence = state.evidenceByContext.get(source);
    const gatewayContextResolver = state.gatewayResolverByContext.get(source);
    if (!evidence && !gatewayContextResolver) {
        return;
    }
    const sourceScope = state.scopeByContext.get(source);
    const targetScope = finalizedContextScopeKey(target);
    const safeEvidence = sourceScope !== undefined &&
        targetScope === sourceScope &&
        activePayload(evidence, Date.now()) !== undefined
        ? evidence
        : unknownChannelAdmissionEvidence();
    if (gatewayContextResolver && sourceScope !== undefined && targetScope === sourceScope) {
        const currentResolver = state.gatewayResolverByContext.get(target);
        if (currentResolver && currentResolver !== gatewayContextResolver) {
            state.gatewayResolverByContext.delete(target);
            state.gatewayResolverConflictsByContext.add(target);
        }
        else if (!state.gatewayResolverConflictsByContext.has(target)) {
            state.gatewayResolverByContext.set(target, gatewayContextResolver);
            state.scopeByContext.set(target, sourceScope);
        }
    }
    if (safeEvidence) {
        state.evidenceByContext.set(target, safeEvidence);
        if (targetScope !== undefined) {
            state.scopeByContext.set(target, targetScope);
        }
    }
}
function activePayload(evidence, now) {
    if (!evidence || state.consumedEvidence.has(evidence)) {
        return undefined;
    }
    const payload = state.payloadByEvidence.get(evidence);
    return payload &&
        payload.generation === state.generation &&
        now - payload.createdAt <= CHANNEL_ADMISSION_EVIDENCE_MAX_AGE_MS
        ? payload
        : undefined;
}
/** Preserve one source exactly; collected sources get one new bounded opaque aggregate. */
export function combineChannelAdmissionEvidence(evidence) {
    if (!state.collectionEnabled) {
        return undefined;
    }
    if (evidence.length === 1) {
        return evidence[0];
    }
    if (evidence.length > CHANNEL_ADMISSION_EVIDENCE_MAX_CONTRIBUTIONS) {
        return mintChannelAdmissionEvidence({
            kind: "leaf",
            contribution: Object.freeze({ participant: { state: "unknown" } }),
        });
    }
    return mintChannelAdmissionEvidence({ kind: "aggregate", sources: Object.freeze([...evidence]) });
}
function inspectContributions(params) {
    const payload = activePayload(params.evidence, params.now);
    if (!payload || !params.evidence || params.seen.has(params.evidence)) {
        return [{ participant: { state: "unknown" } }];
    }
    params.seen.add(params.evidence);
    return payload.kind === "leaf"
        ? [payload.contribution]
        : payload.sources.flatMap((source) => inspectContributions({ ...params, evidence: source }));
}
/** Compare opaque participants without exposing or consuming their raw references. */
export function compareChannelAdmissionParticipants(evidence) {
    const contributions = evidence.flatMap((candidate) => inspectContributions({ evidence: candidate, now: Date.now(), seen: new Set() }));
    if (contributions.length === 0 ||
        contributions.length > CHANNEL_ADMISSION_EVIDENCE_MAX_CONTRIBUTIONS) {
        return "mixed-or-unknown";
    }
    const participants = contributions.map((item) => item.participant);
    const first = participants[0];
    return first?.state === "present" &&
        participants.every((item) => item.state === "present" && item.rawPrincipalRef === first.rawPrincipalRef)
        ? "same"
        : "mixed-or-unknown";
}
function consumeContributions(params) {
    const payload = activePayload(params.evidence, params.now);
    if (!payload || !params.evidence || params.seen.has(params.evidence)) {
        return [{ participant: { state: "unknown" } }];
    }
    params.seen.add(params.evidence);
    state.consumedEvidence.add(params.evidence);
    if (payload.kind === "leaf") {
        return [payload.contribution];
    }
    const contributions = payload.sources.flatMap((source) => consumeContributions({ ...params, evidence: source }));
    return contributions.length <= CHANNEL_ADMISSION_EVIDENCE_MAX_CONTRIBUTIONS
        ? contributions
        : [{ participant: { state: "unknown" } }];
}
function freezeConsumed(value) {
    return Object.freeze({
        ...value,
        invoker: Object.freeze(value.invoker),
    });
}
/** Consume one aggregate at run admission. Missing, forged, stale, or reused carriers are unknown. */
export function consumeChannelAdmissionEvidence(evidence) {
    const contributions = consumeContributions({ evidence, now: Date.now(), seen: new Set() });
    const participants = contributions.map((item) => item.participant);
    const allUnsupported = participants.length > 0 && participants.every((item) => item.state === "unsupported");
    if (allUnsupported) {
        return freezeConsumed({
            ingressState: "unsupported",
            invoker: { state: "unknown" },
            decisionCoverage: "unsupported",
            identifierAuthentication: "unknown",
        });
    }
    const present = participants.filter((item) => item.state === "present");
    const sameParticipant = present.length === participants.length &&
        present.every((item) => item.rawPrincipalRef === present[0]?.rawPrincipalRef);
    if (!sameParticipant || !present[0]) {
        return freezeConsumed({
            ingressState: "unknown",
            invoker: { state: "unknown" },
            decisionCoverage: "unknown",
            identifierAuthentication: "unknown",
        });
    }
    const everyDecisionEnforced = contributions.every((item) => item.decision?.participantAware && item.decision.outcomeAffecting);
    const identifierAuthentication = contributions.some((item) => item.decision?.identifierAuthentication === "affected")
        ? "affected"
        : contributions.some((item) => item.decision?.identifierAuthentication === "evaluated")
            ? "evaluated"
            : contributions.every((item) => item.decision?.identifierAuthentication === "not-evaluated")
                ? "not-evaluated"
                : "unknown";
    return freezeConsumed({
        ingressState: "present",
        invoker: {
            state: "present",
            kind: "person",
            rawPrincipalRef: present[0].rawPrincipalRef,
        },
        assuranceRef: "channel-admission",
        decisionCoverage: everyDecisionEnforced ? "enforced" : "attribution-only",
        identifierAuthentication,
    });
}
/** Queue the channel decision after its exact identity tuple on the shared audit FIFO. */
export function recordChannelAdmissionDecision(params) {
    return state.decisionSink?.(createChannelAdmissionDecisionReceipt(params)) ?? false;
}
