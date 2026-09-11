let publishedOrigin;
/** Install the process-lifecycle snapshot used by terminal channel replies. */
export function prepareMcpAppChannelOrigin(snapshot) {
    const url = new URL(snapshot.origin);
    if (url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash) {
        throw new Error("MCP App channel origin must be an absolute HTTPS origin");
    }
    const owner = Symbol("mcp-app-channel-origin");
    publishedOrigin = { origin: url.origin, reachability: snapshot.reachability, owner };
    return () => {
        if (publishedOrigin?.owner === owner) {
            publishedOrigin = undefined;
        }
    };
}
export function getMcpAppChannelOrigin() {
    return publishedOrigin
        ? { origin: publishedOrigin.origin, reachability: publishedOrigin.reachability }
        : undefined;
}
