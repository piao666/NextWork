// Approval-policy command analysis normalizes shell and argv inputs into the
// shared exec segment shape consumed by risk checks.
import { analyzeArgvCommand, } from "../exec-approvals-analysis.js";
import { detectInlineEvalInSegments } from "./risks.js";
/** Parses a shell or argv command into command segments for approval policy checks. */
export function analyzeCommandForPolicy(params) {
    const analysis = analyzeArgvCommand({ argv: params.argv, cwd: params.cwd, env: params.env });
    if (!analysis.ok) {
        return {
            ok: false,
            source: params.source,
            reason: analysis.reason,
            analysis,
            segments: [],
        };
    }
    return {
        ok: true,
        source: params.source,
        analysis,
        segments: analysis.segments,
    };
}
export function detectPolicyInlineEval(segments) {
    return detectInlineEvalInSegments(segments);
}
