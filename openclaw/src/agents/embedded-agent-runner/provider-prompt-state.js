import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { responsesPromptObserver } from "@openclaw/ai/internal/openai";
import { stableStringify } from "@openclaw/normalization-core";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const PROVIDER_PROMPT_STATES_KEY = Symbol.for("openclaw.providerPromptStates");
const providerPromptStates = resolveGlobalSingleton(PROVIDER_PROMPT_STATES_KEY, () => new Map());
const digest = (serialized) => crypto.createHash("sha256").update(serialized).digest("hex");
/** Returns run-local retry state; restarts and new run ids intentionally have no baseline. */
export function getProviderPromptState(runId) {
    const state = providerPromptStates.get(runId) ?? {};
    providerPromptStates.set(runId, state);
    return state;
}
export function clearProviderPromptState(runId) {
    providerPromptStates.delete(runId);
}
/** Captures the final provider request identity without retaining payload content. */
function snapshotProviderPrompt(params) {
    const scope = stableStringify({
        provider: params.model.provider,
        api: params.model.api,
        model: params.model.id,
        baseUrl: params.model.baseUrl,
        effectiveContextTokenBudget: params.effectiveContextTokenBudget,
    });
    const serialized = stableStringify(params.payload);
    return {
        scopeDigest: digest(scope),
        digest: digest(serialized),
        byteWeight: Buffer.byteLength(serialized),
    };
}
/** Rejects only an exact replay of the last provider-rejected request body. */
function assertProviderPromptRetryProgress(state, candidate) {
    const rejected = state.lastRejected;
    if (rejected?.scopeDigest === candidate.scopeDigest && rejected.digest === candidate.digest) {
        throw new Error("Context overflow: refusing to resend the byte-identical provider payload after a " +
            `context rejection (payloadBytes=${candidate.byteWeight}).`);
    }
}
export function markLastProviderPromptContextRejected(state) {
    const attempted = state.lastAttempt;
    if (attempted) {
        state.lastRejected = attempted;
    }
    return attempted;
}
/** Hashes the post-onPayload body for context-retry admission. */
export function wrapStreamFnWithProviderPromptState(params) {
    return async (model, context, options) => {
        params.state.lastAttempt = undefined; // Custom transports must not leave a stale candidate.
        const originalOnPayload = options?.onPayload;
        const observedOptions = {
            ...options,
            onPayload: async (payload, payloadModel) => {
                const replacement = await originalOnPayload?.(payload, payloadModel);
                const finalPayload = replacement === undefined ? payload : replacement;
                const snapshot = snapshotProviderPrompt({
                    model: payloadModel,
                    payload: finalPayload,
                    effectiveContextTokenBudget: params.effectiveContextTokenBudget,
                });
                assertProviderPromptRetryProgress(params.state, snapshot);
                params.state.lastAttempt = snapshot;
                return finalPayload;
            },
        };
        if (params.recordEvent) {
            responsesPromptObserver.set(observedOptions, (observation) => params.recordEvent?.("provider.prompt.observed", { ...observation }));
        }
        return params.streamFn(model, context, observedOptions);
    };
}
