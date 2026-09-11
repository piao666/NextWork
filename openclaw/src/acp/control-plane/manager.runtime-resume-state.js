/** Recovery helpers for stale ACP persistent session ids and early runtime exits. */
import { resolveSessionIdentityFromMeta } from "@openclaw/acp-core/runtime/session-identity";
import { logVerbose } from "../../globals.js";
import { formatErrorMessage, toErrorObject } from "../../infra/errors.js";
/** Detects acpx exits that are safe to retry with a fresh runtime handle. */
export function isRecoverableManagerAcpxExitError(message) {
    return /^acpx exited with (code \d+|signal [a-z0-9]+)/i.test(message.trim());
}
/** acpx detail code for a persistent session that can no longer be resumed and must be re-created. */
const SESSION_RESUME_REQUIRED_DETAIL_CODE = "SESSION_RESUME_REQUIRED";
/**
 * Detects a "persistent session can no longer be resumed" failure by acpx's
 * structured detail code, on the error itself or anywhere in its cause chain.
 * Keying on the structured code rather than the human reason text is what makes
 * recovery independent of the backend's wording — Claude reports "Resource not
 * found", Kiro reports "Internal error" (RequestError -32603), but both wrap a
 * SessionResumeRequiredError; matching the reason text missed Kiro and left the
 * thread permanently stuck (#87830).
 */
function isRecoverableMissingManagerPersistentSessionError(error) {
    let current = error;
    // Depth-capped to defend against self-referential cause cycles.
    for (let depth = 0; current && depth < 8; depth += 1) {
        if (current.detailCode === SESSION_RESUME_REQUIRED_DETAIL_CODE) {
            return true;
        }
        current = current.cause;
    }
    return false;
}
/** Prepares a one-time fresh-handle retry only before authoritative prompt submission. */
export async function prepareFreshManagerRuntimeHandleRetry(params) {
    if (params.attempt > 0 || params.promptStarted || params.sawTurnOutput) {
        return false;
    }
    if (isRecoverableManagerAcpxExitError(params.error.message)) {
        params.runtimeHandles.clear(params.sessionKey);
        logVerbose(`acp-manager: retrying ${params.sessionKey} with a fresh runtime handle after early turn failure: ${params.error.message}`);
        return true;
    }
    if (!params.runtime ||
        !params.meta ||
        params.meta.mode !== "persistent" ||
        !isRecoverableMissingManagerPersistentSessionError(params.error)) {
        return false;
    }
    const cleared = await clearPersistedRuntimeResumeState({
        cfg: params.cfg,
        sessionKey: params.sessionKey,
        writeSessionMeta: params.writeSessionMeta,
    });
    if (!cleared) {
        return false;
    }
    if (params.runtime.prepareFreshSession) {
        try {
            await params.runtime.prepareFreshSession({
                sessionKey: params.sessionKey,
            });
        }
        catch (error) {
            logVerbose(`acp-manager: failed preparing a fresh persistent session for ${params.sessionKey}: ${formatErrorMessage(error)}`);
            return false;
        }
    }
    params.runtimeHandles.clear(params.sessionKey);
    logVerbose(`acp-manager: retrying ${params.sessionKey} with a fresh persistent session after missing backend resume target: ${params.error.message}`);
    return true;
}
async function clearPersistedRuntimeResumeState(params) {
    const now = Date.now();
    const updated = await params.writeSessionMeta({
        cfg: params.cfg,
        sessionKey: params.sessionKey,
        mutate: (current, entry) => {
            if (!entry) {
                return null;
            }
            const base = current;
            if (!base) {
                return null;
            }
            const currentIdentity = resolveSessionIdentityFromMeta(base);
            if (!currentIdentity?.acpxSessionId && !currentIdentity?.agentSessionId) {
                return base;
            }
            const nextIdentity = {
                state: "pending",
                ...(currentIdentity.acpxRecordId ? { acpxRecordId: currentIdentity.acpxRecordId } : {}),
                source: currentIdentity.source,
                lastUpdatedAt: now,
            };
            return {
                backend: base.backend,
                agent: base.agent,
                runtimeSessionName: base.runtimeSessionName,
                identity: nextIdentity,
                mode: base.mode,
                ...(base.runtimeOptions ? { runtimeOptions: base.runtimeOptions } : {}),
                ...(base.cwd ? { cwd: base.cwd } : {}),
                state: base.state,
                lastActivityAt: now,
                ...(base.lastError ? { lastError: base.lastError } : {}),
            };
        },
    });
    if (!updated) {
        logVerbose(`acp-manager: unable to clear persisted runtime resume state for ${params.sessionKey}`);
        return false;
    }
    return true;
}
/** Clears persisted runtime resume identifiers while preserving the manager session shell. */
export async function discardPersistedManagerRuntimeState(params) {
    const now = Date.now();
    await params.writeSessionMeta({
        cfg: params.cfg,
        sessionKey: params.sessionKey,
        mutate: (current, entry) => {
            if (!entry) {
                return null;
            }
            const base = current;
            if (!base) {
                return null;
            }
            const currentIdentity = resolveSessionIdentityFromMeta(base);
            const nextIdentity = currentIdentity
                ? {
                    state: "pending",
                    ...(currentIdentity.acpxRecordId ? { acpxRecordId: currentIdentity.acpxRecordId } : {}),
                    source: currentIdentity.source,
                    lastUpdatedAt: now,
                }
                : undefined;
            return {
                backend: base.backend,
                agent: base.agent,
                runtimeSessionName: base.runtimeSessionName,
                ...(nextIdentity ? { identity: nextIdentity } : {}),
                mode: base.mode,
                ...(base.runtimeOptions ? { runtimeOptions: base.runtimeOptions } : {}),
                ...(base.cwd ? { cwd: base.cwd } : {}),
                state: "idle",
                lastActivityAt: now,
            };
        },
        failOnError: true,
    });
}
/**
 * Best-effort fresh-session preparation against a maybe-missing backend.
 * Every non-applied path records why it was skipped: a reset that silently
 * skips this step looks successful while the backend keeps resuming the old
 * conversation, which is the worst failure mode for session resets.
 */
export async function tryPrepareFreshManagerRuntimeSession(params) {
    const configuredBackend = (params.meta.backend || params.cfg.acp?.backend || "").trim();
    try {
        const backend = params.deps.getRuntimeBackend(configuredBackend || undefined);
        if (!backend) {
            if (params.missingBackendError) {
                throw toErrorObject(params.missingBackendError, "Non-Error thrown");
            }
            logVerbose(`${params.logPrefix}: fresh-session preparation skipped for ${params.sessionKey}: ACP backend "${configuredBackend || "(default)"}" is not registered`);
            return;
        }
        if (!backend.runtime.prepareFreshSession) {
            logVerbose(`${params.logPrefix}: fresh-session preparation skipped for ${params.sessionKey}: ACP backend "${backend.id}" does not support prepareFreshSession`);
            return;
        }
        await backend.runtime.prepareFreshSession({
            sessionKey: params.sessionKey,
        });
    }
    catch (error) {
        logVerbose(`${params.logPrefix}: unable to prepare fresh session for ${params.sessionKey}: ${formatErrorMessage(error)}`);
    }
}
