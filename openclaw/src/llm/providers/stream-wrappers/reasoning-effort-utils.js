/** Maps OpenClaw thinking levels onto provider reasoning-effort labels. */
export function mapThinkingLevelToReasoningEffort(thinkingLevel) {
    if (thinkingLevel === "off") {
        return "none";
    }
    if (thinkingLevel === "adaptive") {
        return "medium";
    }
    if (thinkingLevel === "max" || thinkingLevel === "ultra") {
        return "xhigh";
    }
    return thinkingLevel;
}
