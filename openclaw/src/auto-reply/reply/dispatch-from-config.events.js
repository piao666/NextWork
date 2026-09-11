export function createReplyDispatchEvent(params) {
    const { shouldSendToolSummaries, ...event } = params;
    return Object.defineProperty(event, "shouldSendToolSummaries", {
        enumerable: true,
        get: shouldSendToolSummaries,
    });
}
