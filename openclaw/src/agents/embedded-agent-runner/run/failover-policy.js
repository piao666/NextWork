function shouldEscalateRetryLimit(reason) {
    return Boolean(reason && reason !== "timeout" && reason !== "format" && reason !== "session_expired");
}
function isTerminalFormatFailure(params) {
    return (params.failoverFailure && params.failoverReason === "format" && params.allowFormatRetry !== true);
}
function shouldRotatePrompt(params) {
    if (params.timedOutByRunBudget) {
        return false;
    }
    return (params.failoverFailure &&
        params.failoverReason !== "timeout" &&
        params.failoverReason !== "tls_certificate" &&
        !isTerminalFormatFailure(params));
}
function isAssistantTimeoutFailure(params) {
    return (params.terminal.kind === "timeout" &&
        params.terminal.source !== "observation" &&
        (params.terminal.source === "idle" || params.terminal.phase === "prompt"));
}
function isConcreteNonTimeoutAssistantFailure(params) {
    return (params.failoverFailure && Boolean(params.failoverReason) && params.failoverReason !== "timeout");
}
function shouldRotateAssistant(params) {
    if (isTerminalFormatFailure(params)) {
        return false;
    }
    if (params.terminal.kind === "timeout" && params.terminal.source === "run_budget") {
        return false;
    }
    const timeoutFailure = isAssistantTimeoutFailure(params);
    const harnessOwnedTimeout = params.harnessOwnsTransport && (timeoutFailure || params.failoverReason === "timeout");
    if (harnessOwnedTimeout && !isConcreteNonTimeoutAssistantFailure(params)) {
        return false;
    }
    const aborted = (params.terminal.kind === "aborted" && params.terminal.source !== "yield_cleanup") ||
        (params.terminal.kind === "timeout" &&
            params.terminal.source !== "observation" &&
            params.terminal.aborted === true);
    return (!aborted && params.failoverFailure) || timeoutFailure;
}
function assistantFallbackReason(params) {
    const failoverReason = params.failoverReason;
    if (params.failoverFailure && failoverReason && failoverReason !== "timeout") {
        return failoverReason;
    }
    return isAssistantTimeoutFailure(params) ? "timeout" : (failoverReason ?? "unknown");
}
/** Preserves an existing retry reason unless the current attempt produced a stronger signal. */
export function mergeRetryFailoverReason(params) {
    return params.failoverReason ?? params.previous ?? (params.timedOut ? "timeout" : null);
}
/**
 * Chooses whether a run should rotate auth profile, switch model fallback,
 * surface the error, continue normally, or return an error payload. Prompt,
 * assistant, and retry-limit stages intentionally use different action sets.
 */
export function resolveRunFailoverDecision(params) {
    if (params.stage === "retry_limit") {
        if (params.fallbackConfigured && shouldEscalateRetryLimit(params.failoverReason)) {
            const fallbackReason = params.failoverReason ?? "unknown";
            return {
                action: "fallback_model",
                reason: fallbackReason,
            };
        }
        return {
            action: "return_error_payload",
        };
    }
    if (params.stage === "prompt") {
        if (params.failoverCode === "cli_max_turns") {
            // Plugin-harness errors can propagate arbitrary string codes through failover-error normalization;
            // normal CLI paths are protected in model-fallback-runner instead.
            return {
                action: "surface_error",
                reason: params.failoverReason,
            };
        }
        if (params.externalAbort) {
            return {
                action: "surface_error",
                reason: params.failoverReason,
            };
        }
        if (params.timedOutByRunBudget) {
            return {
                action: "surface_error",
                reason: params.failoverReason,
            };
        }
        if (params.harnessOwnsTransport && params.failoverReason === "timeout") {
            // Plugin harness lifecycle timeouts must stay inside the harness boundary;
            // only prompt request timeouts proven replay-safe may enter model fallback.
            if (params.promptTimeoutFallbackSafe === true && params.fallbackConfigured) {
                return {
                    action: "fallback_model",
                    reason: "timeout",
                };
            }
            return {
                action: "surface_error",
                reason: params.failoverReason,
            };
        }
        if (!params.profileRotated && shouldRotatePrompt(params)) {
            return {
                action: "rotate_profile",
                reason: params.failoverReason,
            };
        }
        if (params.fallbackConfigured && params.failoverFailure && !isTerminalFormatFailure(params)) {
            return {
                action: "fallback_model",
                reason: params.failoverReason ?? "unknown",
            };
        }
        return {
            action: "surface_error",
            reason: params.failoverReason,
        };
    }
    if (params.signalOwnedInterruption ||
        ((params.terminal.kind === "aborted" || params.terminal.kind === "timeout") &&
            params.terminal.source === "external")) {
        return {
            action: "surface_error",
            reason: params.failoverReason,
        };
    }
    if (isTerminalFormatFailure(params)) {
        return {
            action: "surface_error",
            reason: params.failoverReason,
        };
    }
    if (params.failoverFailure && params.failoverReason === "tls_certificate") {
        return params.fallbackConfigured
            ? {
                action: "fallback_model",
                reason: "tls_certificate",
            }
            : {
                action: "surface_error",
                reason: "tls_certificate",
            };
    }
    const assistantShouldRotate = shouldRotateAssistant(params);
    if (!params.profileRotated && assistantShouldRotate) {
        return {
            action: "rotate_profile",
            reason: params.failoverReason,
        };
    }
    if (assistantShouldRotate && params.fallbackConfigured) {
        return {
            action: "fallback_model",
            reason: assistantFallbackReason(params),
        };
    }
    if (!assistantShouldRotate) {
        return {
            action: "continue_normal",
        };
    }
    return {
        action: "surface_error",
        reason: params.failoverReason,
    };
}
