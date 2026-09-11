import { extractCliErrorMessage } from "../cli-output.js";
import { coerceToFailoverError, FailoverError, resolveFailoverStatus } from "../failover-error.js";
export function createCliFailoverError(message, reason, context, options) {
    return new FailoverError(message, {
        reason,
        ...context,
        status: resolveFailoverStatus(reason),
        ...options,
    });
}
export function createCliExitFailoverError(params) {
    const candidates = params.candidates.map((candidate) => candidate.trim()).filter(Boolean);
    const structuredError = candidates.map((candidate) => extractCliErrorMessage(candidate)).find(Boolean) ?? null;
    const classified = [structuredError, ...candidates]
        .flatMap((candidate) => (candidate ? [coerceToFailoverError(candidate, params.context)] : []))
        .find((error) => error !== null);
    const message = structuredError || classified?.message || candidates[0] || params.fallbackMessage;
    const reason = classified?.reason ?? (candidates.length === 0 ? params.emptyReason : undefined) ?? "unknown";
    const code = reason === "context_overflow"
        ? "cli_context_overflow"
        : candidates.length === 0 && params.retryEmptyFailure
            ? "cli_unknown_empty_failure"
            : undefined;
    return createCliFailoverError(message, reason, params.context, { code });
}
