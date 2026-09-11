import { DEFAULT_AGENT_WORKSPACE_DIR } from "../agents/workspace-default.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveUserPath } from "../utils.js";
import { resolveSetupInferenceCandidateBrandId } from "./setup-inference-brand.js";
export const setupInferenceLog = createSubsystemLogger("system-agent/setup-inference");
/**
 * Inference is the one required onboarding step (docs/cli/setup.md
 * "Setup bootstrap"). This module gives structured clients (macOS app) the
 * same ladder the conversation uses, with one hard guarantee: a candidate is
 * persisted as the default model only after a real completion round-trips.
 * A failing candidate must never leave config pointing at a broken model.
 */
export const SETUP_INFERENCE_TEST_TIMEOUT_MS = 90000;
export const SETUP_INFERENCE_TEST_PROMPT = "Reply with the single word OK. Do not use tools.";
const PROVIDER_AUTO_SETUP_KIND_PREFIX = "provider-auto:";
export const AUTO_LOCAL_MODEL_LEAN_ANNOUNCEMENT = "This model is small, so I set up the lean surface — switching to a bigger model later lifts it.";
/**
 * The config commit may have happened, so callers must verify current setup
 * instead of treating this like a definitive candidate failure and retrying.
 */
export class SetupInferenceActivationIndeterminateError extends Error {
    name = "SetupInferenceActivationIndeterminateError";
}
export class SetupInferenceActivationUnavailableError extends Error {
    name = "SetupInferenceActivationUnavailableError";
}
/**
 * The live-tested owner no longer matches current config. Activation maps this
 * to `{ ok: false, status: "auth" }` so the guided-onboarding ladder can move
 * to its next candidate instead of crashing the CLI.
 */
export class SetupInferenceOwnerDriftError extends Error {
    name = "SetupInferenceOwnerDriftError";
}
export class SetupInferenceCancelledError extends Error {
    constructor() {
        super("Provider login was cancelled.");
    }
}
export function throwIfSetupInferenceCancelled(params) {
    if (params.signal?.aborted || params.isCancelled?.()) {
        throw new SetupInferenceCancelledError();
    }
}
export async function waitForProviderAuth(promise, signal) {
    if (!signal) {
        return await promise;
    }
    if (signal.aborted) {
        throw new SetupInferenceCancelledError();
    }
    let rejectAborted;
    const aborted = new Promise((_resolve, reject) => {
        rejectAborted = reject;
    });
    const onAbort = () => rejectAborted?.(new SetupInferenceCancelledError());
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        return await Promise.race([promise, aborted]);
    }
    finally {
        signal.removeEventListener("abort", onAbort);
    }
}
export function toProviderAutoSetupKind(choiceId) {
    return `${PROVIDER_AUTO_SETUP_KIND_PREFIX}${encodeURIComponent(choiceId)}`;
}
export function parseProviderAutoSetupChoiceId(kind) {
    if (!kind.startsWith(PROVIDER_AUTO_SETUP_KIND_PREFIX)) {
        return undefined;
    }
    const encoded = kind.slice(PROVIDER_AUTO_SETUP_KIND_PREFIX.length);
    if (!encoded) {
        return undefined;
    }
    try {
        return decodeURIComponent(encoded) || undefined;
    }
    catch {
        return undefined;
    }
}
export function invalidSetupConfigError(snapshot) {
    const issue = snapshot.issues?.[0];
    const detail = issue ? ` (${issue.path ? `${issue.path}: ` : ""}${issue.message})` : "";
    return `OpenClaw config ${snapshot.path} is invalid${detail}. Fix it before running setup.`;
}
export async function redactSetupInferenceError(message, ...apiKeys) {
    const secrets = new Set(apiKeys
        .flatMap((apiKey) => [apiKey, apiKey?.trim()])
        .filter((value) => Boolean(value)));
    let redacted = message;
    for (const secret of Array.from(secrets).toSorted((a, b) => b.length - a.length)) {
        redacted = redacted.split(secret).join("[redacted]");
    }
    const { redactToolPayloadText } = await import("../logging/redact.js");
    return redactToolPayloadText(redacted);
}
export function resolveCandidatePresentation(candidate, authChoices) {
    const choice = authChoices.find((entry) => entry.choiceId === candidate.kind ||
        entry.deprecatedChoiceIds?.includes(candidate.kind) === true);
    const brandId = resolveSetupInferenceCandidateBrandId(candidate, choice?.providerId);
    return {
        ...(brandId ? { brandId } : {}),
        ...(choice?.icon ? { icon: choice.icon } : {}),
        ...(choice?.website ? { website: choice.website } : {}),
    };
}
export function resolveSetupInferenceWorkspace(snapshot) {
    const config = snapshot.exists && snapshot.valid ? (snapshot.sourceConfig ?? snapshot.config) : undefined;
    return resolveUserPath(config?.agents?.defaults?.workspace?.trim() || DEFAULT_AGENT_WORKSPACE_DIR);
}
