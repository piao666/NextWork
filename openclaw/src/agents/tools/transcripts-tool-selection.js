import { transcriptSessionSelector } from "../../transcripts/store.js";
import { activeSessions, authorizeTranscriptSource, readTranscriptStringParam, resolveSourceProvider, toolText, } from "./transcripts-tool-runtime.js";
function sameSessionIdentity(left, right) {
    return left.sessionId === right.sessionId && left.startedAt === right.startedAt;
}
function ownsTranscriptSession(ctx, session) {
    const ownerAgentId = session.metadata?.agentId;
    if (typeof ownerAgentId === "string") {
        return ownerAgentId === ctx.agentId;
    }
    // Shipped ownerless rows stay with main; provider access still decides whether
    // the current caller may act on an account-bound canonical source.
    return ctx.agentId ? ctx.agentId === "main" : ctx.caller?.kind === "operator";
}
export async function canAccessTranscriptSession(ctx, session, action) {
    if (!ownsTranscriptSession(ctx, session)) {
        return false;
    }
    const provider = resolveSourceProvider(session.source.providerId, ctx);
    if (!provider) {
        return ctx.caller?.kind === "operator";
    }
    try {
        await authorizeTranscriptSource({ action, ctx, provider, source: session.source });
        return true;
    }
    catch {
        return false;
    }
}
export async function resolveTranscriptToolSession(params) {
    const explicit = params.rawParams.selector !== undefined;
    if (explicit === (params.rawParams.sessionId !== undefined)) {
        throw new Error("Provide exactly one of selector or sessionId for stop or summarize.");
    }
    const value = readTranscriptStringParam(params.rawParams, explicit ? "selector" : "sessionId", {
        required: true,
        trim: true,
    });
    params.ctx.assertCallerActive?.();
    const exactActive = explicit ? undefined : activeSessions.get(value);
    const { qualified, unqualified } = params.store.matchSessionEntries(value);
    let entry;
    // Current raw handles can span historical dates, but never another raw ID
    // or a conflicting qualified meaning. Authorization cannot break a tie.
    const preferActive = !qualified.length &&
        exactActive &&
        unqualified.every((candidate) => candidate.session.sessionId === value);
    if (preferActive) {
        entry = {
            session: exactActive.session,
            selector: transcriptSessionSelector(exactActive.session),
        };
    }
    else {
        const candidates = explicit ? qualified : [...qualified, ...unqualified];
        const distinct = candidates.filter((candidate, index) => candidates.findIndex((other) => sameSessionIdentity(candidate.session, other.session)) ===
            index);
        if (distinct.length > 1) {
            throw new Error("Ambiguous transcripts session; pass selector from start, import, status, or the local transcripts list.");
        }
        entry = distinct[0];
    }
    const activeCandidate = preferActive
        ? exactActive
        : entry && activeSessions.get(entry.session.sessionId);
    const selectedActive = entry && activeCandidate && sameSessionIdentity(entry.session, activeCandidate.session)
        ? activeCandidate
        : undefined;
    // A durable same-tuple rewrite cannot rebind an admitted capture's authority.
    // Historical selection still authorizes the canonical stored source.
    const session = selectedActive?.session ?? entry?.session;
    if (!entry ||
        !session ||
        !(await canAccessTranscriptSession(params.ctx, session, params.action))) {
        throw new Error(`transcripts session not found: ${value}`);
    }
    return { session, selector: entry.selector, activeCandidate, selectedActive };
}
export function isTranscriptSelectionCurrent(selection) {
    return activeSessions.get(selection.session.sessionId) === selection.activeCandidate;
}
export function transcriptSelectionNoLongerActive(selection) {
    const sessionId = selection.session.sessionId;
    return toolText(`Transcripts session no longer active: ${sessionId}`, {
        sessionId,
        selector: selection.selector,
        skipped: true,
    });
}
