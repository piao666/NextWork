/** Canonical operational instance and optional enabled execution-identity evidence. */
import { randomUUID } from "node:crypto";
import { isExecutionIdentityCollectionEnabled } from "../audit/audit-config.js";
import { createExecutionIdentityAdmissionToken, enqueueExecutionIdentityContextAtAdmission, } from "../audit/execution-identity-admission.js";
import { executionIdentitySpawnAdmission } from "../audit/execution-identity-spawn-admission.js";
import { claimAgentRunDelegatedAuthority, getAgentRunLifecycleGeneration, releaseAgentRunDelegatedAuthority, validateAgentRunDelegatedAuthority, } from "../infra/agent-run-registry.js";
const delegatedAuthorityLeases = new WeakMap();
const activeNativeHookRecoveryLeases = new Map();
function bindAdmittedRunDelegatedAuthority(context) {
    activeNativeHookRecoveryLeases.delete(context.operationalRunInstance.runId);
    const authority = claimAgentRunDelegatedAuthority(context.operationalRunInstance);
    const lease = { authority, foregroundClosed: false };
    delegatedAuthorityLeases.set(context, lease);
}
/** Reads the immutable outer-run authority without reviving a closed claim. */
export function getAdmittedRunDelegatedAuthority(context) {
    const lease = delegatedAuthorityLeases.get(context);
    return lease && !lease.foregroundClosed && validateAgentRunDelegatedAuthority(lease.authority)
        ? lease.authority
        : undefined;
}
/** Captures an exact admitted-run assertion for work that may cross an await boundary. */
export function resolveAdmittedRunActiveAssertion(context, signal) {
    const operationalRunInstance = context.operationalRunInstance;
    const authority = getAdmittedRunDelegatedAuthority(context);
    if (!authority) {
        return undefined;
    }
    return () => {
        if (signal?.aborted ||
            context.operationalRunInstance !== operationalRunInstance ||
            getAdmittedRunDelegatedAuthority(context) !== authority) {
            throw new Error("admitted run authority is no longer active");
        }
    };
}
/** Idempotently compare-releases the authority captured by this admission. */
export function closeAdmittedRunDelegatedAuthority(context) {
    const lease = delegatedAuthorityLeases.get(context);
    if (!lease || lease.foregroundClosed) {
        return false;
    }
    lease.foregroundClosed = true;
    releaseAgentRunDelegatedAuthority(lease.authority);
    return true;
}
/** Recovery-only lease for the already-created native pre-tool policy callback. */
export function retainAdmittedRunBeforeToolCallRecovery(context) {
    const lease = delegatedAuthorityLeases.get(context);
    const runId = context.operationalRunInstance.runId;
    if (!lease ||
        lease.foregroundClosed ||
        activeNativeHookRecoveryLeases.has(runId) ||
        !validateAgentRunDelegatedAuthority(lease.authority)) {
        return undefined;
    }
    activeNativeHookRecoveryLeases.set(runId, lease);
    const assertActive = () => {
        if (getAgentRunLifecycleGeneration() !== lease.authority.lifecycleGeneration ||
            activeNativeHookRecoveryLeases.get(runId) !== lease) {
            throw new Error("admitted run native hook recovery is no longer active");
        }
    };
    return Object.freeze({
        assertActive,
        release: () => {
            if (activeNativeHookRecoveryLeases.get(runId) === lease) {
                activeNativeHookRecoveryLeases.delete(runId);
            }
        },
    });
}
/** Creates a one-shot recovery admission owned by the durable recovery resolver. */
export function createExecutionIdentityRecoveryAdmission(params) {
    let consumed = false;
    return Object.freeze({
        retryOnly: params.retryOnly,
        consume: (runId) => {
            if (consumed) {
                return Object.freeze({ accepted: false });
            }
            consumed = true;
            if (params.expectedOperationalRunId !== undefined &&
                params.expectedOperationalRunId !== runId) {
                return Object.freeze({ accepted: false });
            }
            // The trusted recovery resolver binds the current operational owner separately.
            // Without that explicit binding, only the token's original run may redeem it.
            const token = params.expectedOperationalRunId !== undefined || params.token?.runId === runId
                ? params.token
                : undefined;
            return Object.freeze({ accepted: true, ...(token ? { token } : {}) });
        },
    });
}
export function createOperationalRunInstanceRef(runId) {
    return Object.freeze({ instanceId: randomUUID(), runId });
}
/** Prepares a system-owned run without selecting its eventual execution runtime early. */
export function prepareSystemAgentRunAdmission(cfg, runId, agentId, boundary) {
    return prepareAgentRunAdmission({
        cfg,
        operationalRunInstance: createOperationalRunInstanceRef(runId),
        facts: {
            runId,
            agentId,
            ingress: { kind: "system", boundary, state: "present" },
        },
    });
}
/**
 * Freezes ingress facts before preparation while deferring allocation/capture until the
 * authoritative runtime owner is selected immediately before execution.
 */
export function prepareAgentRunAdmission(params) {
    const operationalRunInstance = params.operationalRunInstance;
    if (operationalRunInstance.runId !== params.facts.runId) {
        throw new Error("operational run instance disagrees with prepared admission");
    }
    let admittedRuntimeKind;
    let admittedRuntimeInstanceId;
    let admitted;
    let admittedContext;
    let closed = false;
    return Object.freeze({
        operationalRunInstance,
        close: () => {
            closed = true;
            if (admittedContext) {
                closeAdmittedRunDelegatedAuthority(admittedContext);
            }
            else {
                void admitted?.then(closeAdmittedRunDelegatedAuthority).catch(() => undefined);
            }
        },
        admit: (runtimeKind, runtimeInstanceId) => {
            if (closed) {
                return Promise.reject(new Error("prepared execution context is already closed"));
            }
            // The first runtime that actually executes fixes the captured runtime fact.
            // Later fallback paths reuse this exact admission instead of recapturing identity.
            const fixedRuntimeKind = (admittedRuntimeKind ??= runtimeKind);
            admittedRuntimeInstanceId ??= runtimeInstanceId?.trim() || undefined;
            admitted ??= (async () => {
                const facts = executionIdentitySpawnAdmission({
                    operation: "attach",
                    value: { ...params.facts, runtime: { kind: fixedRuntimeKind } },
                    extra: executionIdentitySpawnAdmission({ operation: "read", value: params.facts }),
                });
                const context = admitPreparedAgentRun({
                    cfg: params.cfg,
                    facts,
                    operationalRunInstance,
                    runtimeInstanceId: admittedRuntimeInstanceId,
                    ...(params.recovery ? { recovery: params.recovery } : {}),
                });
                admittedContext = context;
                try {
                    await params.onAdmitted?.(context);
                    if (closed || !getAdmittedRunDelegatedAuthority(context)) {
                        throw new Error("prepared execution authority closed during admission");
                    }
                    return context;
                }
                catch (error) {
                    closeAdmittedRunDelegatedAuthority(context);
                    throw error;
                }
            })();
            return admitted;
        },
    });
}
/** Resolves a host-only continuation or validates an already-admitted internal caller. */
export async function resolvePreparedRunAdmission(params) {
    if (params.admittedRunContext && params.preparedRunAdmission) {
        throw new Error("run cannot carry both prepared and admitted execution contexts");
    }
    const admitted = params.preparedRunAdmission
        ? await params.preparedRunAdmission.admit(params.runtimeKind, params.runtimeInstanceId)
        : params.admittedRunContext;
    if (!admitted || admitted.operationalRunInstance.runId !== params.runId) {
        throw new Error("prepared execution context is unavailable or disagrees with the run");
    }
    const lease = delegatedAuthorityLeases.get(admitted);
    if (lease && !getAdmittedRunDelegatedAuthority(admitted)) {
        throw new Error("prepared execution authority is no longer active");
    }
    return admitted;
}
function consumeRecoveryAdmission(params) {
    const consumed = typeof params.admission?.consume === "function"
        ? params.admission.consume(params.runId)
        : Object.freeze({ accepted: false });
    const token = consumed.token;
    if (!token) {
        return consumed;
    }
    return Object.freeze({
        accepted: consumed.accepted,
        token: Object.isFrozen(token) ? token : Object.freeze(token),
    });
}
/**
 * Owns the single post-prepare allocation/adoption/capture decision for an execution.
 * Queue loss remains audit loss only; the admitted execution keeps its exact token object.
 */
function admitPreparedAgentRun(params) {
    if (params.operationalRunInstance.runId !== params.facts.runId) {
        throw new Error("operational run instance disagrees with prepared admission");
    }
    const operationalRunInstance = params.operationalRunInstance;
    // Consume the one-shot recovery lease even while collection is disabled so a
    // later operational instance cannot adopt evidence that belonged to this run.
    const recovery = consumeRecoveryAdmission({
        admission: params.recovery,
        runId: params.facts.runId,
    });
    if (!isExecutionIdentityCollectionEnabled(params.cfg)) {
        const context = Object.freeze({ operationalRunInstance });
        bindAdmittedRunDelegatedAuthority(context);
        return context;
    }
    const executionIdentityToken = recovery.token ??
        (!params.recovery || (recovery.accepted && !params.recovery.retryOnly)
            ? createExecutionIdentityAdmissionToken(params.facts.runId)
            : undefined);
    if (!executionIdentityToken) {
        const context = Object.freeze({ operationalRunInstance });
        bindAdmittedRunDelegatedAuthority(context);
        return context;
    }
    enqueueExecutionIdentityContextAtAdmission(params.facts, {
        enabled: true,
        token: executionIdentityToken,
        runtimeInstanceId: params.runtimeInstanceId,
        retryOnly: params.recovery?.retryOnly === true,
    });
    const context = Object.freeze({ operationalRunInstance, executionIdentityToken });
    bindAdmittedRunDelegatedAuthority(context);
    return context;
}
