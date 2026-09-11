/**
 * OpenAI text verbosity normalization for provider-owned stream parameters.
 *
 * Invalid operator-supplied values are ignored with a warning instead of leaking into API payloads.
 */
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { log } from "./embedded-agent-runner/logger.js";
function normalizeOpenAITextVerbosity(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "low" || normalized === "medium" || normalized === "high") {
        return normalized;
    }
    return undefined;
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function resolveOpenAITextVerbosity(extraParams) {
    const raw = extraParams?.textVerbosity ?? extraParams?.text_verbosity;
    const normalized = normalizeOpenAITextVerbosity(raw);
    if (raw !== undefined && normalized === undefined) {
        const rawSummary = typeof raw === "string" ? raw : typeof raw;
        log.warn(`ignoring invalid OpenAI text verbosity param: ${rawSummary}`);
    }
    return normalized;
}
