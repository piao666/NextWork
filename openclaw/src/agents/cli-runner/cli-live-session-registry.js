import { sha256Hex } from "../../infra/crypto-digest.js";
import { resolveAdmittedRunActiveAssertion } from "../admitted-run-context.js";
import { createCliFailoverError } from "./exit-error.js";
import { buildCliLiveSessionFingerprint } from "./live-session-fingerprint.js";
import { cliBackendLog } from "./log.js";
const MAX_LIVE_SESSIONS = 16;
const liveSessions = new Map();
function buildCliLiveRegistryKey(owner) {
    return `${owner.backendId}:${buildCliLiveOwnerKey(owner)}`;
}
/** Hashes the account/agent/auth/session tuple shared by queue and registry ownership. */
export function buildCliLiveOwnerKey(input) {
    return sha256Hex(JSON.stringify({
        agentAccountId: input.agentAccountId,
        agentId: input.agentId,
        authProfileId: input.authProfileId,
        sessionId: input.sessionId,
        sessionKey: input.sessionKey,
    }));
}
function buildCliLiveSessionKey(context) {
    return buildCliLiveRegistryKey({
        backendId: context.backendResolved.id,
        agentAccountId: context.params.agentAccountId,
        agentId: context.params.agentId,
        authProfileId: context.effectiveAuthProfileId,
        sessionId: context.params.sessionId,
        sessionKey: context.params.sessionKey,
    });
}
/** Returns whether this owner still has an in-process plugin-owned session. */
export function hasCliLiveSession(owner) {
    return getCliLiveSessionGeneration(owner) !== undefined;
}
/** Returns the opaque generation of this owner's registered execution session. */
export function getCliLiveSessionGeneration(owner) {
    return liveSessions.get(buildCliLiveRegistryKey(owner))?.handle.generation;
}
/** Reads owner-private standing approvals only from this exact current live process. */
export function getCliLiveSessionApprovalGrants(context) {
    return liveSessions.get(buildCliLiveSessionKey(context))?.approvalGrants;
}
/** Closes the live execution session associated with a prepared run context, if one exists. */
export async function closeCliLiveSession(context, reason) {
    const record = liveSessions.get(buildCliLiveSessionKey(context));
    if (!record) {
        return;
    }
    // close removes its registry record synchronously; retain the private record
    // until its original child exits and process-owned artifacts finish cleanup.
    record.handle.close(reason);
    await (record.cleanupPromise ?? record.handle.waitForExit());
}
function ensureCliLiveSessionCapacity(context) {
    if (liveSessions.size < MAX_LIVE_SESSIONS) {
        return;
    }
    for (const { handle } of liveSessions.values()) {
        if (handle.isIdle()) {
            handle.close("idle");
            return;
        }
    }
    throw createCliFailoverError("Too many CLI live sessions are active.", "rate_limit", {
        provider: context.params.provider,
        model: context.modelId,
        sessionId: context.params.sessionId,
        lane: context.params.lane,
    });
}
/** Returns whether this prepared local plugin transport may retain its execution process. */
export function acceptsCliLiveSession(context) {
    return (context.executionTarget.kind === "plugin" &&
        context.preparedBackend.backend.liveSession !== undefined &&
        context.preparedBackend.backend.output === "jsonl" &&
        context.preparedBackend.backend.input === "stdin");
}
/** Creates host-owned lifecycle authority without exposing owner keys or bearer material. */
export function createCliLiveSessionCapability(params) {
    const ownerKey = buildCliLiveSessionKey(params.context);
    const fingerprint = buildCliLiveSessionFingerprint({
        context: params.context,
        argv: params.argv,
        env: params.env,
    });
    const grant = params.context.preparedBackend.mcpClientGrantCapture;
    if (Boolean(grant) !== Boolean(params.captureKey)) {
        throw new Error("CLI live process and current turn disagree about MCP capture ownership.");
    }
    const requiredSessionError = (code) => createCliFailoverError("Managed CLI live session is no longer reusable.", "session_expired", {
        provider: params.context.params.provider,
        model: params.context.modelId,
        sessionId: params.context.params.sessionId,
        lane: params.context.params.lane,
    }, { code });
    const assertActive = () => {
        const assertion = resolveAdmittedRunActiveAssertion(params.context.params.admittedRunContext, params.abortSignal);
        if (!assertion) {
            throw new Error("CLI live session turn is no longer active.");
        }
        assertion();
    };
    const requireRegisteredRecord = (handle) => {
        assertActive();
        const record = liveSessions.get(ownerKey);
        if (handle.fingerprint !== fingerprint || record?.handle !== handle) {
            throw new Error("CLI live session no longer belongs to this admitted run.");
        }
        if (params.requiredGeneration && params.requiredGeneration !== handle.generation) {
            throw requiredSessionError("cli_live_session_changed");
        }
        return record;
    };
    return Object.freeze({
        fingerprint,
        current: () => {
            assertActive();
            const handle = liveSessions.get(ownerKey)?.handle;
            if (params.requiredGeneration && handle?.generation !== params.requiredGeneration) {
                throw requiredSessionError(handle ? "cli_live_session_changed" : "cli_live_session_missing");
            }
            if (params.requiredGeneration && handle?.fingerprint !== fingerprint) {
                throw requiredSessionError("cli_live_session_changed");
            }
            return handle;
        },
        register: (handle) => {
            assertActive();
            if (params.requiredGeneration) {
                throw requiredSessionError("cli_live_session_changed");
            }
            if (handle.fingerprint !== fingerprint ||
                !handle.generation.trim() ||
                liveSessions.has(ownerKey) ||
                // Owner keys stay private; one process handle must never cross owners.
                Array.from(liveSessions.values()).some((record) => record.handle === handle)) {
                throw new Error("CLI live session registration does not match its admitted owner.");
            }
            ensureCliLiveSessionCapacity(params.context);
            const cleanup = params.claimResources?.();
            const record = {
                handle,
                approvalGrants: new Set(),
                ...(cleanup ? { cleanup } : {}),
                ...(grant && params.captureKey
                    ? {
                        capture: {
                            token: grant.transportToken,
                            key: params.captureKey,
                            revoke: grant.revokeProcessToken,
                        },
                    }
                    : {}),
            };
            liveSessions.set(ownerKey, record);
            cliBackendLog.info(`cli live session start: provider=${params.context.backendResolved.id} model=${params.context.normalizedModel} activeSessions=${liveSessions.size}`);
        },
        activate: (handle) => {
            const record = requireRegisteredRecord(handle);
            if (Boolean(record.capture) !== Boolean(grant)) {
                throw new Error("CLI live session MCP topology changed across admitted turns.");
            }
            if (record.capture && grant) {
                // Transfer the exact current admission before activating the original
                // child capture header; copied bearers never carry authority alone.
                grant.adoptProcessToken(record.capture.token);
                requireRegisteredRecord(handle);
                params.beginCapture(record.capture.key);
            }
        },
        remove: (handle) => {
            const record = liveSessions.get(ownerKey);
            if (record?.handle !== handle) {
                return;
            }
            record.capture?.revoke();
            liveSessions.delete(ownerKey);
            record.approvalGrants.clear();
            if (record.cleanup) {
                // Native runtime artifacts remain process-owned until its child exits.
                record.cleanupPromise = handle.waitForExit().then(record.cleanup);
                void record.cleanupPromise.catch((error) => {
                    cliBackendLog.warn(`cli live session cleanup failed: ${String(error)}`);
                });
            }
        },
    });
}
