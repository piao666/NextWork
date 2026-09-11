import { createHash } from "node:crypto";
import { parseConversationRouteContext, } from "./conversation-route-context.js";
/** Binds queued authority to the exact route facts admitted by the Gateway. */
export function resolveConversationRouteFingerprint(route) {
    const context = route.routeContext
        ? parseConversationRouteContext(route.routeContext)
        : undefined;
    return createHash("sha256")
        .update(JSON.stringify([
        route.channel,
        route.accountId,
        route.kind,
        route.peerId,
        route.target,
        route.parentConversationRef ?? null,
        route.threadId ?? null,
        route.nativeChannelId ?? null,
        route.nativeDirectUserId ?? null,
        route.routeContextObserved === true,
        context ?? null,
    ]))
        .digest("hex");
}
