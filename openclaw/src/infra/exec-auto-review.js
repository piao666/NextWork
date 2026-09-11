import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { sanitizeTerminalText } from "../../packages/terminal-core/src/safe-text.js";
import { formatErrorMessage } from "./errors.js";
/** Keeps reviewer and provider explanations safe for human-facing approval text. */
export function normalizeExecAutoReviewRationale(value, fallback) {
    const text = normalizeOptionalString(typeof value === "string" ? value : undefined);
    const sanitized = sanitizeTerminalText(text ?? fallback)
        .replace(/[\p{Cf}\u2028\u2029]/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
    return truncateUtf16Safe(sanitized || fallback, 500);
}
/** Turns reviewer and provider failures into a bounded, redacted human-review decision. */
export function buildExecAutoReviewFailureDecision(prefix, error) {
    return {
        decision: "ask",
        risk: "unknown",
        rationale: normalizeExecAutoReviewRationale(`${prefix}: ${formatErrorMessage(error)}`, prefix),
    };
}
/** Reviewer failures become ask decisions; each approval owner applies its own policy. */
export async function resolveExecAutoReviewDecision(reviewer, input) {
    try {
        return await reviewer(input);
    }
    catch (error) {
        return buildExecAutoReviewFailureDecision("exec reviewer failed", error);
    }
}
/**
 * Conservative fallback used when no model-backed reviewer is available.
 * Auto mode must never become a static allowlist; without a reviewer, defer to
 * the normal human approval route.
 */
export const defaultExecAutoReviewer = (input) => {
    return {
        decision: "ask",
        rationale: `no model-backed exec reviewer is configured for ${input.host}`,
        risk: input.analysis.inlineEval ? "medium" : "unknown",
    };
};
