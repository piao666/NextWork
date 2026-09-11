import { stripMentions, stripStructuralPrefixes } from "./mentions.js";
/** True when a message only changes directive state and has no agent body. */
export function isDirectiveOnly(params) {
    const { directives, cleanedBody, ctx, cfg, agentId, isGroup } = params;
    if (!directives.hasThinkDirective &&
        !directives.hasVerboseDirective &&
        !directives.hasTraceDirective &&
        !directives.hasFastDirective &&
        !directives.hasReasoningDirective &&
        !directives.hasElevatedDirective &&
        !directives.hasExecDirective &&
        !directives.hasModelDirective &&
        !directives.hasQueueDirective) {
        return false;
    }
    // Native arguments belong to their command even when the inline parser leaves invalid prose.
    if (directives.nativeCommand) {
        return true;
    }
    const stripped = stripStructuralPrefixes(cleanedBody ?? "");
    // Group mentions are routing syntax, not meaningful agent body text.
    const noMentions = isGroup ? stripMentions(stripped, ctx, cfg, agentId) : stripped;
    return noMentions.length === 0;
}
