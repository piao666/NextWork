/**
 * Resolves subagent thinking-level inheritance and overrides. Spawning uses
 * this helper to patch the child session without leaking invalid caller input.
 */
import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeThinkLevel } from "../../../auto-reply/thinking.shared.js";
/** Resolves subagent thinking override and initial session patch from caller/agent config. */
export function resolveSubagentThinkingOverride(params) {
    const requesterSubagents = asOptionalObjectRecord(asOptionalObjectRecord(params.requesterAgentConfig)?.subagents);
    const targetSubagents = asOptionalObjectRecord(asOptionalObjectRecord(params.targetAgentConfig)?.subagents);
    const defaultSubagents = asOptionalObjectRecord(params.cfg.agents?.defaults?.subagents);
    const resolvedThinkingDefaultRaw = normalizeOptionalString(requesterSubagents?.thinking) ??
        normalizeOptionalString(targetSubagents?.thinking) ??
        normalizeOptionalString(defaultSubagents?.thinking);
    const overrideCandidateRaw = params.thinkingOverrideRaw || resolvedThinkingDefaultRaw;
    if (overrideCandidateRaw) {
        const normalizedThinking = normalizeThinkLevel(overrideCandidateRaw);
        if (!normalizedThinking) {
            return {
                status: "error",
                thinkingCandidateRaw: overrideCandidateRaw,
            };
        }
        return {
            status: "ok",
            thinkingOverride: normalizedThinking,
            initialSessionPatch: {
                thinkingLevel: normalizedThinking,
            },
        };
    }
    if (!params.callerThinkingRaw) {
        return {
            status: "ok",
            thinkingOverride: undefined,
            initialSessionPatch: {},
        };
    }
    const normalizedThinking = normalizeThinkLevel(params.callerThinkingRaw);
    if (!normalizedThinking) {
        return {
            status: "ok",
            thinkingOverride: undefined,
            initialSessionPatch: {},
        };
    }
    return {
        status: "ok",
        thinkingOverride: undefined,
        initialSessionPatch: {
            thinkingLevel: normalizedThinking,
        },
    };
}
