// Transcript write contexts carry the admitted run fence and teardown tracking
// through nested session-manager callbacks.
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
const ownedTranscriptWriteContext = new AsyncLocalStorage();
// Compare concrete files when available; SQLite markers fall back to session
// identity because they are storage references rather than filesystem paths.
function normalizeConcretePathForCompare(value) {
    const trimmed = value?.trim();
    if (!trimmed || !path.isAbsolute(trimmed) || !trimmed.endsWith(".jsonl")) {
        return undefined;
    }
    return path.resolve(trimmed);
}
function contextMatches(params) {
    const normalizeTarget = (target) => {
        const agentId = target?.agentId?.trim();
        const sessionId = target?.sessionId?.trim();
        const sessionKey = target?.sessionKey?.trim();
        const storePath = target?.storePath?.trim();
        return sessionKey && storePath
            ? { agentId, sessionId, sessionKey, storePath: path.resolve(storePath) }
            : undefined;
    };
    const contextTarget = normalizeTarget(params.context.sessionTarget);
    const requestedTarget = normalizeTarget(params.sessionTarget);
    if (params.context.sessionTarget || params.sessionTarget) {
        return Boolean(contextTarget &&
            requestedTarget &&
            contextTarget.sessionKey === requestedTarget.sessionKey &&
            contextTarget.storePath === requestedTarget.storePath &&
            (!contextTarget.agentId ||
                !requestedTarget.agentId ||
                contextTarget.agentId === requestedTarget.agentId) &&
            (!contextTarget.sessionId ||
                !requestedTarget.sessionId ||
                contextTarget.sessionId === requestedTarget.sessionId));
    }
    const contextSessionFile = normalizeConcretePathForCompare(params.context.sessionFile);
    const sessionFile = normalizeConcretePathForCompare(params.sessionFile);
    if (contextSessionFile && sessionFile) {
        return contextSessionFile === sessionFile;
    }
    const contextSessionKey = params.context.sessionKey?.trim();
    const sessionKey = params.sessionKey?.trim();
    return Boolean(contextSessionKey && sessionKey && contextSessionKey === sessionKey);
}
/** Runs transcript writes with the admitted run's teardown and writer-fence context. */
export async function withOwnedSessionTranscriptWrites(context, run) {
    return await ownedTranscriptWriteContext.run(context, run);
}
/** Runs detached work without retaining an attempt-owned transcript context. */
export function runWithoutOwnedSessionTranscriptWrites(run) {
    return ownedTranscriptWriteContext.exit(run);
}
export function bindOwnedSessionTranscriptWrites(context, run) {
    return (...args) => ownedTranscriptWriteContext.run(context, () => run(...args));
}
/** Returns the matching admitted-run fence for a durable write boundary. */
export function getOwnedSessionTranscriptWriterFence(params = {}) {
    const context = ownedTranscriptWriteContext.getStore();
    if (!context || (Object.keys(params).length > 0 && !contextMatches({ context, ...params }))) {
        return undefined;
    }
    const initial = context.initialWriter;
    if (initial) {
        return (initial.committedFence ?? {
            expectedLifecycleRevision: undefined,
            expectedWriterRunId: initial.writerRunId,
        });
    }
    const target = context.sessionTarget;
    const expectedWriterRunId = target?.expectedWriterRunId?.trim();
    return expectedWriterRunId
        ? { expectedLifecycleRevision: target?.expectedLifecycleRevision, expectedWriterRunId }
        : undefined;
}
/** Inherit only the exact host-minted first-insert owner across attempt preparation. */
export function getOwnedSessionTranscriptInitialWriter(params) {
    const context = ownedTranscriptWriteContext.getStore();
    if (!context?.initialWriter) {
        return undefined;
    }
    if (!contextMatches({ context, ...params }) ||
        context.sessionTarget?.sessionId !== params.sessionTarget?.sessionId ||
        context.sessionTarget?.agentId !== params.sessionTarget?.agentId) {
        throw new SessionTranscriptWriterClaimReboundError();
    }
    return context.initialWriter;
}
function assertTranscriptWriteContext(context, scope) {
    if (!context?.assertCommitAllowed && !context?.initialWriter) {
        return;
    }
    if (!contextMatches({ context, sessionTarget: scope }) ||
        context.sessionTarget?.sessionId !== scope.sessionId ||
        context.sessionTarget?.agentId !== scope.agentId) {
        throw new SessionTranscriptWriterClaimReboundError();
    }
    context.assertCommitAllowed?.();
    context.initialWriter?.assertActive();
}
/** A guarded context cannot silently become an unfenced write to another target. */
export function assertOwnedTranscriptWriteCommit(scope) {
    assertTranscriptWriteContext(ownedTranscriptWriteContext.getStore(), scope);
}
/** Retained post-commit work must revalidate its original owner, not its invocation context. */
export function captureOwnedTranscriptWriteAssertion(scope) {
    const context = ownedTranscriptWriteContext.getStore();
    const target = { ...scope };
    return () => assertTranscriptWriteContext(context, target);
}
/** Applies the admitted-run fence inherited by a matching synchronous writer. */
export function withOwnedSessionTranscriptWriterFence(scope) {
    const fence = getOwnedSessionTranscriptWriterFence({
        sessionKey: scope.sessionKey,
        sessionTarget: scope,
    });
    return fence ? { ...scope, ...fence } : scope;
}
export class SessionTranscriptWriterClaimReboundError extends Error {
    constructor(cause) {
        super("session writer claim changed before transcript persistence", { cause });
        this.name = "SessionTranscriptWriterClaimReboundError";
    }
}
export async function runWithOwnedSessionTranscriptWrite(params, run) {
    const context = ownedTranscriptWriteContext.getStore();
    if (!context || !contextMatches({ context, ...params })) {
        return await run();
    }
    return await context.withTranscriptWrite(run);
}
