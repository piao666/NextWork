const MESSAGE_TOOL_THREAD_READ_HINT = ' Missing thread context: action="read" + threadId.';
export function appendMessageToolVisibleReplyHint(description, sourceReplyDeliveryMode, requireExplicitTarget) {
    if (sourceReplyDeliveryMode !== "message_tool_only") {
        return description;
    }
    const targetGuidance = requireExplicitTarget
        ? "send needs target."
        : "target defaults current source; set only elsewhere.";
    return `${description} This turn visible reply: action="send" + message; ${targetGuidance} Set final=false for progress. Set final=true, or omit it, for the completed reply. Final answer private.`;
}
export function appendMessageToolReadHint(description, actions) {
    for (const action of actions) {
        if (action === "read") {
            return `${description}${MESSAGE_TOOL_THREAD_READ_HINT}`;
        }
    }
    return description;
}
