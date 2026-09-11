import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { consumeSessionWorkAdmissionHandoff, } from "../../sessions/session-lifecycle-admission.js";
export class ExpectedExistingSessionChangedError extends Error {
    constructor(message) {
        super(message);
        this.name = "ExpectedExistingSessionChangedError";
    }
}
export function resolveExpectedExistingSessionConstraint(params) {
    const sessionId = normalizeOptionalString(params.expectedExistingSessionId);
    if (!sessionId) {
        return { ok: true };
    }
    if (!params.canUseInternalRuntimeHandoff) {
        return {
            ok: false,
            error: "expectedExistingSessionId is reserved for backend callers.",
        };
    }
    const handoffId = normalizeOptionalString(params.internalRuntimeHandoffId);
    return {
        ok: true,
        constraint: { sessionId, ...(handoffId ? { handoffId } : {}) },
    };
}
export function validateExpectedExistingSessionTarget(params) {
    if (!params.constraint) {
        return undefined;
    }
    if (!params.requestedSessionKey) {
        return "expectedExistingSessionId requires an explicit session key.";
    }
    if (params.requestedSessionId && params.requestedSessionId !== params.constraint.sessionId) {
        return "conflicting session identity constraints.";
    }
    return undefined;
}
export function assertExpectedExistingSession(params) {
    if (params.constraint && params.entry?.sessionId !== params.constraint.sessionId) {
        throw new ExpectedExistingSessionChangedError(params.message);
    }
}
export function consumeExpectedSessionWorkAdmission(params) {
    const handoffId = params.constraint?.handoffId;
    if (!handoffId) {
        return undefined;
    }
    const lease = consumeSessionWorkAdmissionHandoff({
        handoffId,
        scope: params.scope,
        identities: params.identities,
        onInterrupt: params.onInterrupt,
    });
    if (!lease) {
        throw new Error("session work admission handoff is unavailable");
    }
    return lease;
}
