/** Formats model-fallback notice state for UI/status messages and persisted transition tracking. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { formatRawAssistantErrorForUi } from "../agents/embedded-agent-helpers.js";
import { areRuntimeModelRefsEquivalent } from "../agents/model-runtime-aliases.js";
import { formatProviderModelRef } from "./model-runtime.js";
const FALLBACK_REASON_PART_MAX = 80;
const TRANSIENT_FALLBACK_REASONS = new Set([
    "rate_limit",
    "overloaded",
    "timeout",
    "empty_response",
    "no_error_details",
    "unclassified",
]);
const TRANSIENT_ERROR_DETAIL_HINT_RE = /\b(?:429|5\d\d|too many requests|usage limit|quota|try again in|retry[- ]after|seconds?|minutes?|hours?|temporarily unavailable|overloaded|service unavailable|throttl\w*)\b/i;
function truncateFallbackReasonPart(value, max = FALLBACK_REASON_PART_MAX) {
    const text = value.replace(/\s+/g, " ").trim();
    if (text.length <= max) {
        return text;
    }
    return `${truncateUtf16Safe(text, max - 1).trimEnd()}…`;
}
function formatFallbackAttemptErrorPreview(attempt) {
    const rawError = attempt.error?.trim();
    if (!rawError) {
        return undefined;
    }
    if (!attempt.reason || !TRANSIENT_FALLBACK_REASONS.has(attempt.reason)) {
        return undefined;
    }
    // Only expose transient-looking raw details; permanent/auth errors can leak noisy provider text.
    if (!TRANSIENT_ERROR_DETAIL_HINT_RE.test(rawError)) {
        return undefined;
    }
    const formatted = formatRawAssistantErrorForUi(rawError)
        .replace(/^⚠️\s*/, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!formatted || /unknown error/i.test(formatted)) {
        return undefined;
    }
    return formatted;
}
function formatFallbackAttemptReason(attempt) {
    const errorPreview = formatFallbackAttemptErrorPreview(attempt);
    if (errorPreview) {
        return errorPreview;
    }
    const reason = attempt.reason?.trim();
    if (reason) {
        return reason.replace(/_/g, " ");
    }
    const code = attempt.code?.trim();
    if (code) {
        return code;
    }
    if (typeof attempt.status === "number") {
        return `HTTP ${attempt.status}`;
    }
    return truncateFallbackReasonPart(attempt.error || "error");
}
function formatFallbackAttemptSummary(attempt) {
    return `${formatProviderModelRef(attempt.provider, attempt.model)} ${formatFallbackAttemptReason(attempt)}`;
}
function buildFallbackReasonSummary(attempts) {
    const firstAttempt = attempts[0];
    const firstReason = firstAttempt
        ? formatFallbackAttemptReason(firstAttempt)
        : "selected model unavailable";
    const moreAttempts = attempts.length > 1 ? ` (+${attempts.length - 1} more attempts)` : "";
    return `${truncateFallbackReasonPart(firstReason)}${moreAttempts}`;
}
function buildFallbackAttemptSummaries(attempts) {
    return attempts.map((attempt) => truncateFallbackReasonPart(formatFallbackAttemptSummary(attempt)));
}
/** Builds the visible notice shown when runtime falls back from the selected model. */
export function buildFallbackNotice(params) {
    const selected = formatProviderModelRef(params.selectedProvider, params.selectedModel);
    const active = formatProviderModelRef(params.activeProvider, params.activeModel);
    if (areRuntimeModelRefsEquivalent(selected, active, { config: params.cfg })) {
        return null;
    }
    const reasonSummary = buildFallbackReasonSummary(params.attempts);
    return `↪️ Model Fallback: ${active} (selected ${selected}; ${reasonSummary})`;
}
/** Builds the visible notice shown when runtime returns to the selected model. */
export function buildFallbackClearedNotice(params) {
    const selected = formatProviderModelRef(params.selectedProvider, params.selectedModel);
    const previous = normalizeOptionalString(params.previousActiveModel);
    if (previous && previous !== selected) {
        return `↪️ Model Fallback cleared: ${selected} (was ${previous})`;
    }
    return `↪️ Model Fallback cleared: ${selected}`;
}
/** Resolves fallback state transitions and the next persisted notice-state fields. */
export function resolveFallbackTransition(params) {
    const selectedModelRef = formatProviderModelRef(params.selectedProvider, params.selectedModel);
    const activeModelRef = formatProviderModelRef(params.activeProvider, params.activeModel);
    const previousState = {
        selectedModel: normalizeOptionalString(params.state?.fallbackNotice?.selectedModel),
        activeModel: normalizeOptionalString(params.state?.fallbackNotice?.activeModel),
        reason: normalizeOptionalString(params.state?.fallbackNotice?.reason),
    };
    const comparisonOptions = { config: params.cfg };
    const fallbackActive = !areRuntimeModelRefsEquivalent(selectedModelRef, activeModelRef, comparisonOptions);
    const fallbackTransitioned = fallbackActive &&
        (previousState.selectedModel !== selectedModelRef ||
            previousState.activeModel !== activeModelRef);
    const previousStateMatchesCurrent = previousState.selectedModel === selectedModelRef &&
        previousState.activeModel === activeModelRef;
    const previousStateWasRealFallback = previousStateMatchesCurrent
        ? fallbackActive
        : Boolean(previousState.selectedModel &&
            previousState.activeModel &&
            !areRuntimeModelRefsEquivalent(previousState.selectedModel, previousState.activeModel, comparisonOptions));
    const fallbackCleared = !fallbackActive && previousStateWasRealFallback;
    const reasonSummary = buildFallbackReasonSummary(params.attempts);
    const attemptSummaries = buildFallbackAttemptSummaries(params.attempts);
    const nextState = fallbackActive
        ? {
            selectedModel: selectedModelRef,
            activeModel: activeModelRef,
            reason: reasonSummary,
        }
        : {
            selectedModel: undefined,
            activeModel: undefined,
            reason: undefined,
        };
    const stateChanged = previousState.selectedModel !== nextState.selectedModel ||
        previousState.activeModel !== nextState.activeModel ||
        previousState.reason !== nextState.reason;
    return {
        selectedModelRef,
        activeModelRef,
        fallbackActive,
        fallbackTransitioned,
        fallbackCleared,
        reasonSummary,
        attemptSummaries,
        previousState,
        nextState,
        stateChanged,
    };
}
