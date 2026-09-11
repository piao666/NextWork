/** Shared attempt, error, and harness helpers for model fallback execution. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { TRANSCRIPT_NOT_CONTINUABLE_ERROR_CODE } from "../../packages/agent-core/src/errors.js";
import { isCronTerminalAbortReasonText } from "../cron/service/execution-errors.js";
import { formatErrorMessage, toErrorObject } from "../infra/errors.js";
import { isCommandLaneTaskTimeoutError } from "../process/command-queue.js";
import { findAgentRunTerminalOutcome } from "./agent-run-terminal-error.js";
import { isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId } from "./agent-runtime-id.js";
import { externalCliDiscoveryForProviders } from "./auth-profiles/external-cli-discovery.js";
import { isOpenClawAbortableWrapper } from "./embedded-agent-runner/run/abortable.js";
import { FailoverError, buildFailoverRemediationHint, describeFailoverError, isFailoverError, isNonProviderRuntimeCoordinationError, resolveModelFallbackError, } from "./failover-error.js";
import { isLikelyContextOverflowError } from "./failover/classify.js";
import { MissingAgentHarnessError, isAgentHarnessPreflightError } from "./harness/errors.js";
import { resolveAgentHarnessPolicy } from "./harness/policy.js";
import { getRegisteredAgentHarness } from "./harness/registry.js";
import { logModelFallbackDecision, } from "./model-fallback-observation.js";
import { modelKey } from "./model-ref-shared.js";
import { isCliRuntimeAlias } from "./model-runtime-aliases.js";
import { isCliProvider } from "./model-selection-cli.js";
import { isAgentRunDirectAbortReason, isAgentRunRestartAbortReason } from "./run-termination.js";
import { isSandboxProvisioningError } from "./sandbox/provisioning-error.js";
import { runWithDeferredSessionSuspension, suspendSession, } from "./session-suspension.js";
export function isFallbackSummaryError(err) {
    return (isFailoverError(err) && Array.isArray(err.attempts) && err.soonestCooldownExpiry !== undefined);
}
export function resolveFallbackAuthScope(params) {
    if (params.userLockedAuthProfileId) {
        return params.userLockedAuthProfileId;
    }
    // resolveAuthProfileOrder places the profile selected for this model first.
    return params.profileIds?.find((id) => id.trim())?.trim();
}
export function isTranscriptNotContinuableError(err) {
    return (Boolean(err) &&
        typeof err === "object" &&
        err.code === TRANSCRIPT_NOT_CONTINUABLE_ERROR_CODE);
}
function isTerminalAbortReasonString(reason) {
    return isCronTerminalAbortReasonText(reason);
}
function getErrorCauseCandidates(err) {
    const candidates = [];
    if ("cause" in err && err.cause !== undefined) {
        candidates.push(err.cause);
        if (err.cause instanceof Error && "cause" in err.cause && err.cause.cause !== undefined) {
            candidates.push(err.cause.cause);
        }
    }
    return candidates;
}
function isTerminalAbortCandidate(candidate) {
    if (typeof candidate === "string") {
        return isTerminalAbortReasonString(candidate);
    }
    if (!(candidate instanceof Error)) {
        return false;
    }
    return (isAgentRunRestartAbortReason(candidate) ||
        candidate.name === "TimeoutError" ||
        candidate.name === "ClientDisconnectError" ||
        isTerminalAbortReasonString(candidate.message));
}
function isTerminalAbort(signal) {
    if (!signal?.aborted) {
        return false;
    }
    const reason = signal.reason;
    return reason instanceof Error
        ? [reason, ...getErrorCauseCandidates(reason)].some(isTerminalAbortCandidate)
        : isTerminalAbortCandidate(reason);
}
function isTerminalAbortFromError(err) {
    if (!(err instanceof Error)) {
        return false;
    }
    if (isAgentRunRestartAbortReason(err)) {
        return true;
    }
    const causeCandidates = getErrorCauseCandidates(err);
    if (err.name !== "AbortError") {
        return false;
    }
    if (causeCandidates.some(isAgentRunRestartAbortReason)) {
        return true;
    }
    return isOpenClawAbortableWrapper(err) && causeCandidates.some(isTerminalAbortCandidate);
}
function isCallerAbortSignal(signal) {
    return signal?.aborted === true;
}
function isAgentRunTerminalTimeout(err) {
    return findAgentRunTerminalOutcome(err)?.status === "timeout";
}
function buildFallbackSuccess(params) {
    return { outcome: "completed", ...params };
}
async function runFallbackCandidate(params) {
    try {
        const run = () => params.options
            ? params.run(params.provider, params.model, params.options)
            : params.run(params.provider, params.model);
        const result = params.deferSessionSuspension
            ? await runWithDeferredSessionSuspension(run, params.onDeferredSessionSuspension)
            : await run();
        return { ok: true, result };
    }
    catch (err) {
        if (params.captureHarnessPreflight && isAgentHarnessPreflightError(err)) {
            return { ok: false, error: err };
        }
        if (isAgentRunTerminalTimeout(err) ||
            isCommandLaneTaskTimeoutError(err) ||
            isAgentHarnessPreflightError(err) ||
            isSandboxProvisioningError(err)) {
            throw err;
        }
        const fallbackError = resolveModelFallbackError(err, {
            provider: params.provider,
            model: params.model,
            sessionId: params.attribution?.sessionId,
            lane: params.attribution?.lane,
        });
        if (fallbackError.kind === "coordination" ||
            isTerminalAbort(params.abortSignal) ||
            isCallerAbortSignal(params.abortSignal) ||
            isAgentRunDirectAbortReason(err) ||
            isAgentRunRestartAbortReason(err) ||
            isTerminalAbortFromError(err)) {
            throw err;
        }
        return { ok: false, error: fallbackError.kind === "failover" ? fallbackError.error : err };
    }
}
export async function runFallbackAttempt(params) {
    const runResult = await runFallbackCandidate(params);
    if (!runResult.ok) {
        return { error: runResult.error };
    }
    const classification = await params.classifyResult?.({
        result: runResult.result,
        provider: params.provider,
        model: params.model,
        attempt: params.attempt,
        total: params.total,
    });
    const classifiedError = resolveResultClassificationError(classification, params);
    if (!classifiedError) {
        return {
            success: buildFallbackSuccess({
                result: runResult.result,
                provider: params.provider,
                model: params.model,
                attempts: params.attempts,
            }),
        };
    }
    if (isTerminalAbort(params.abortSignal) || isCallerAbortSignal(params.abortSignal)) {
        throw toErrorObject(classifiedError, "Non-Error thrown");
    }
    const preserveResultOnExhaustion = classification &&
        "preserveResultOnExhaustion" in classification &&
        classification.preserveResultOnExhaustion === true;
    return {
        error: classifiedError,
        classifiedResult: {
            result: runResult.result,
            provider: params.provider,
            model: params.model,
        },
        ...(preserveResultOnExhaustion
            ? {
                exhaustionResult: {
                    result: runResult.result,
                    provider: params.provider,
                    model: params.model,
                    priority: typeof classification.preserveResultPriority === "number" &&
                        Number.isFinite(classification.preserveResultPriority)
                        ? classification.preserveResultPriority
                        : 0,
                },
            }
            : {}),
    };
}
function resolveResultClassificationError(classification, params) {
    if (!classification) {
        return null;
    }
    if ("error" in classification) {
        return classification.error;
    }
    const message = normalizeOptionalString(classification.message);
    return message
        ? new FailoverError(message, {
            reason: classification.reason ?? "unknown",
            provider: params.provider,
            model: params.model,
            sessionId: params.attribution?.sessionId,
            lane: params.attribution?.lane,
            status: classification.status,
            code: classification.code,
            rawError: classification.rawError,
        })
        : null;
}
export function sameModelCandidate(a, b) {
    return a.provider === b.provider && a.model === b.model;
}
export function resolveNextFallbackCandidateIndex(params) {
    for (let index = params.currentIndex + 1; index < params.candidates.length; index += 1) {
        const candidate = params.candidates[index];
        if (candidate && !params.excludedProviders.has(candidate.provider)) {
            return index;
        }
    }
    return params.candidates.length;
}
function isCliAgentRuntime(runtime, cfg) {
    const normalized = normalizeOptionalString(runtime);
    if (!normalized) {
        return false;
    }
    return isCliRuntimeAlias(normalized) || isCliProvider(normalized, cfg);
}
export async function resolveModelFallbackCandidateHarnessAuthPrecheck(params) {
    const { agentHarnessRuntimeOverride, explicitAgentRuntime, runtime, runtimeSource } = resolveModelFallbackCandidateAgentRuntime(params);
    const result = (skipsProviderAuthCooldown) => ({
        skipsProviderAuthCooldown,
        agentHarnessRuntimeOverride,
    });
    if (!params.cfg) {
        return result(false);
    }
    if (!explicitAgentRuntime && isCliProvider(params.provider, params.cfg)) {
        return result(true);
    }
    if (!runtime) {
        return result(false);
    }
    if (runtime === "openclaw" ||
        runtime === "auto" ||
        (runtime === "codex" && runtimeSource === "implicit")) {
        return result(false);
    }
    await params.prepareAgentHarnessRuntime?.({
        provider: params.provider,
        model: params.model,
        agentHarnessRuntimeOverride,
    });
    if (getRegisteredAgentHarness(runtime)) {
        // A prepared harness owns its transport/auth even when a CLI backend happens
        // to reuse the same id. Runtime identity must be resolved before auth preflight.
        return result(true);
    }
    if (isCliAgentRuntime(runtime, params.cfg)) {
        // CLI runtimes own their transport/auth, so stale OpenClaw provider
        // profile state must not block the candidate before the CLI starts.
        return result(true);
    }
    throw new MissingAgentHarnessError(runtime);
}
export function resolveModelFallbackCandidateAgentRuntime(params) {
    const agentHarnessRuntimeOverride = params.resolveAgentHarnessRuntimeOverride?.(params.provider, params.model);
    const agentRuntimeOverride = normalizeOptionalAgentRuntimeId(agentHarnessRuntimeOverride);
    const explicitAgentRuntime = agentRuntimeOverride && !isDefaultAgentRuntimeId(agentRuntimeOverride)
        ? agentRuntimeOverride
        : undefined;
    if (!params.cfg) {
        return {
            agentHarnessRuntimeOverride,
            explicitAgentRuntime,
            runtime: explicitAgentRuntime,
        };
    }
    const harnessPolicy = resolveAgentHarnessPolicy({
        provider: params.provider,
        modelId: params.model,
        config: params.cfg,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
    });
    return {
        agentHarnessRuntimeOverride,
        explicitAgentRuntime,
        runtime: explicitAgentRuntime ?? harnessPolicy.runtime,
        runtimeSource: explicitAgentRuntime ? "model" : harnessPolicy.runtimeSource,
    };
}
function resolveCandidateAttemptError(described, candidate) {
    if (described.rawError &&
        (!described.provider ||
            (described.provider === candidate.provider &&
                (!described.model || described.model === candidate.model)))) {
        return described.rawError;
    }
    return described.message;
}
export function recordFailedCandidateAttempt(params) {
    const described = describeFailoverError(params.error);
    const error = resolveCandidateAttemptError(described, params.candidate);
    params.attempts.push({
        provider: params.candidate.provider,
        model: params.candidate.model,
        error,
        reason: described.reason ?? "unknown",
        authMode: described.authMode,
        status: described.status,
        code: described.code,
    });
    return logModelFallbackDecision({
        decision: "candidate_failed",
        runId: params.runId,
        sessionId: params.sessionId,
        lane: params.lane,
        requestedProvider: params.requestedProvider ?? params.candidate.provider,
        requestedModel: params.requestedModel ?? params.candidate.model,
        candidate: params.candidate,
        attempt: params.attempt,
        total: params.total,
        reason: described.reason,
        status: described.status,
        code: described.code,
        error,
        nextCandidate: params.nextCandidate,
        isPrimary: params.isPrimary,
        requestedModelMatched: params.requestedModelMatched,
        fallbackConfigured: params.fallbackConfigured,
    });
}
export function appendFailedCandidateAttempt(params) {
    const described = describeFailoverError(params.error);
    params.attempts.push({
        provider: params.candidate.provider,
        model: params.candidate.model,
        error: resolveCandidateAttemptError(described, params.candidate),
        reason: described.reason ?? "unknown",
        authMode: described.authMode,
        status: described.status,
        code: described.code,
    });
}
export function resolveLiveSessionModelSwitchRedirectIndex(params) {
    const targetKey = modelKey(params.error.provider, params.error.model);
    const targetIndex = params.candidates.findIndex((candidate) => modelKey(candidate.provider, candidate.model) === targetKey);
    if (targetIndex === -1) {
        throw params.error;
    }
    return targetIndex > params.currentIndex ? targetIndex : null;
}
export function hasDifferentLiveSessionRuntimeSelection(params) {
    const normalizeRuntime = (runtime) => {
        const normalized = normalizeOptionalAgentRuntimeId(runtime);
        return normalized && !isDefaultAgentRuntimeId(normalized) ? normalized : undefined;
    };
    return (normalizeRuntime(params.currentAgentHarnessRuntimeOverride) !==
        normalizeRuntime(params.error.agentRuntimeOverride));
}
export function throwFallbackFailureSummary(params) {
    if (params.attempts.length <= 1 && params.lastError) {
        throw toErrorObject(params.lastError, "Non-Error thrown");
    }
    if (params.attribution?.sessionId) {
        void suspendSession({
            cfg: params.cfg,
            agentId: params.agentId,
            agentDir: params.agentDir,
            sessionId: params.attribution.sessionId,
            reason: "circuit_open",
            failedProvider: params.attempts.at(-1)?.provider ?? "unknown",
            failedModel: params.attempts.at(-1)?.model ?? "unknown",
        });
    }
    const summary = params.attempts.length > 0 ? params.attempts.map(params.formatAttempt).join(" | ") : "unknown";
    const remediation = buildFailoverRemediationHint(params.lastError);
    const message = remediation
        ? `All ${params.label} failed (${params.attempts.length || params.candidates.length}): ${summary}. ${remediation}`
        : `All ${params.label} failed (${params.attempts.length || params.candidates.length}): ${summary}`;
    const attempts = params.attempts.map((attempt) => ({
        ...attempt,
        reason: attempt.reason ?? "unknown",
    }));
    const lastAttempt = attempts.at(-1);
    throw new FailoverError(message, {
        reason: lastAttempt?.reason ?? "unknown",
        provider: lastAttempt?.provider,
        model: lastAttempt?.model,
        // Recovery must not infer OAuth from the provider after candidate errors collapse here.
        authMode: lastAttempt?.authMode,
        status: lastAttempt?.status,
        code: lastAttempt?.code,
        cause: params.lastError instanceof Error ? params.lastError : undefined,
        sessionId: params.attribution?.sessionId,
        lane: params.attribution?.lane,
        attempts,
        soonestCooldownExpiry: params.soonestCooldownExpiry ?? null,
    });
}
export function resolveFallbackSoonestCooldownExpiry(params) {
    if (!params.authRuntime || !params.authStore) {
        return null;
    }
    // Refresh from persisted state because embedded attempts can update auth
    // cooldowns through a separate store instance while the fallback loop runs.
    const refreshedStore = params.authRuntime.loadAuthProfileStoreForRuntime(params.agentDir, {
        readOnly: true,
        externalCli: externalCliDiscoveryForProviders({
            cfg: params.cfg,
            providers: params.candidates.map((candidate) => candidate.provider),
        }),
    });
    let soonest = null;
    for (const candidate of params.candidates) {
        const ids = params.authRuntime.resolveAuthProfileOrder({
            cfg: params.cfg,
            store: refreshedStore,
            provider: candidate.provider,
        });
        const candidateSoonest = params.authRuntime.getSoonestCooldownExpiry(refreshedStore, ids, {
            forModel: candidate.model,
        });
        if (typeof candidateSoonest === "number" &&
            Number.isFinite(candidateSoonest) &&
            (soonest === null || candidateSoonest < soonest)) {
            soonest = candidateSoonest;
        }
    }
    return soonest;
}
export function shouldDiscardDeferredSessionSuspension(params) {
    return (isTerminalAbort(params.abortSignal) ||
        isCallerAbortSignal(params.abortSignal) ||
        isAgentRunTerminalTimeout(params.error) ||
        isAgentRunDirectAbortReason(params.error) ||
        isAgentRunRestartAbortReason(params.error) ||
        isTerminalAbortFromError(params.error) ||
        isCommandLaneTaskTimeoutError(params.error) ||
        isNonProviderRuntimeCoordinationError(params.error) ||
        isTranscriptNotContinuableError(params.error) ||
        isLikelyContextOverflowError(formatErrorMessage(params.error)));
}
