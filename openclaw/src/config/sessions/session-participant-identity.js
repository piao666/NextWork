import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { Value } from "typebox/value";
import { SessionParticipantIdentitySchema, } from "../../../packages/gateway-protocol/src/schema/session-participant.js";
export function participantIdentityNamespace(identity) {
    if (identity.type === "profile" || identity.type === "agent") {
        return JSON.stringify({ type: identity.type });
    }
    if (identity.type === "remote") {
        return JSON.stringify({
            type: identity.type,
            pluginId: identity.pluginId,
            domain: identity.domain,
            idKind: identity.idKind,
        });
    }
    if (identity.type === "observation") {
        return JSON.stringify({
            type: identity.type,
            pluginId: identity.pluginId,
            accountId: identity.accountId,
            senderKind: identity.senderKind,
        });
    }
    return JSON.stringify({
        type: identity.type,
        actorType: identity.actorType,
        source: identity.source,
    });
}
export function readParticipantIdentity(namespace, id) {
    const parsed = JSON.parse(namespace);
    if (isRecord(parsed)) {
        const identity = { ...parsed, id };
        if (Value.Check(SessionParticipantIdentitySchema, identity)) {
            return identity;
        }
    }
    throw new Error("Session participant identity is invalid; run openclaw doctor --fix.");
}
/** Inputs/aliases sum; retried cross-store copies retain the largest recorded aggregate. */
export function mergeParticipantAggregate(current, incoming, mode) {
    if (!current) {
        return incoming;
    }
    return {
        contribution_count: mode === "sum"
            ? current.contribution_count + incoming.contribution_count
            : Math.max(current.contribution_count, incoming.contribution_count),
        // A new observation cannot establish the first input of an ambiguous old history.
        first_prompted_at: current.first_prompted_at === null || incoming.first_prompted_at === null
            ? null
            : Math.min(current.first_prompted_at, incoming.first_prompted_at),
        last_prompted_at: current.last_prompted_at === null
            ? incoming.last_prompted_at
            : incoming.last_prompted_at === null
                ? current.last_prompted_at
                : Math.max(current.last_prompted_at, incoming.last_prompted_at),
    };
}
