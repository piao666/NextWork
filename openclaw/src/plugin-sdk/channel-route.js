// Channel route helpers define plugin-facing route keys for inbound message sessions.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, normalizeOptionalThreadValue, } from "../../packages/normalization-core/src/string-coerce.js";
import { normalizeOptionalAccountId } from "../routing/account-id.js";
/** Normalizes a route thread id while preserving provider string ids. */
export function normalizeRouteThreadId(value) {
    return normalizeOptionalThreadValue(value);
}
/** Stringifies a normalized thread id for stable route keys and comparisons. */
export function stringifyRouteThreadId(value) {
    const normalized = normalizeRouteThreadId(value);
    return normalized == null ? undefined : String(normalized);
}
/** Converts loose channel/account/target/thread input into a normalized route reference. */
export function normalizeChannelRouteRef(input) {
    if (!input) {
        return undefined;
    }
    const channel = normalizeLowercaseStringOrEmpty(input.channel);
    const accountId = typeof input.accountId === "string" ? normalizeOptionalAccountId(input.accountId) : undefined;
    const to = normalizeOptionalString(input.to);
    const rawTo = normalizeOptionalString(input.rawTo);
    const threadId = normalizeRouteThreadId(input.threadId);
    if (!channel && !to && !accountId && threadId == null) {
        return undefined;
    }
    return {
        ...(channel ? { channel } : {}),
        ...(accountId ? { accountId } : {}),
        ...(to
            ? {
                target: {
                    to,
                    ...(rawTo && rawTo !== to ? { rawTo } : {}),
                    ...(input.chatType ? { chatType: input.chatType } : {}),
                },
            }
            : {}),
        ...(threadId != null
            ? {
                thread: {
                    id: threadId,
                    ...(input.threadKind ? { kind: input.threadKind } : {}),
                    ...(input.threadSource ? { source: input.threadSource } : {}),
                },
            }
            : {}),
    };
}
/** Returns the normalized destination id for a route reference. */
export function channelRouteTarget(route) {
    return route?.target?.to;
}
/** Returns the normalized thread id for a route reference. */
export function channelRouteThreadId(route) {
    return route?.thread?.id;
}
/** Normalizes raw target-only route input. */
export function normalizeChannelRouteTarget(input) {
    return input ? normalizeChannelRouteRef(input) : undefined;
}
/** Builds a JSON route dedupe key that remains unambiguous when route parts contain separators. */
export function channelRouteDedupeKey(input) {
    const route = normalizeChannelRouteTarget(input);
    return JSON.stringify([
        route?.channel ?? "",
        route?.target?.to ?? "",
        route?.accountId ?? "",
        stringifyRouteThreadId(route?.thread?.id) ?? "",
    ]);
}
function threadIdsEqual(left, right) {
    const normalizedLeft = stringifyRouteThreadId(left);
    const normalizedRight = stringifyRouteThreadId(right);
    return normalizedLeft === normalizedRight;
}
function accountsCompatible(left, right) {
    return !left || !right || left === right;
}
function accountsEqual(left, right) {
    return (left ?? "") === (right ?? "");
}
/**
 * Checks strict route equality after normalization.
 * Missing account ids are not compatible here; use share-conversation helpers for parent/child
 * matching where omitted account/thread values intentionally widen the route.
 */
export function channelRoutesMatchExact(params) {
    const { left, right } = params;
    if (!left || !right) {
        return false;
    }
    // Exact route equality treats a missing account differently from an explicit account.
    return (left.channel === right.channel &&
        left.target?.to === right.target?.to &&
        accountsEqual(left.accountId, right.accountId) &&
        threadIdsEqual(left.thread?.id, right.thread?.id));
}
/** Checks whether two normalized routes point at the same conversation or parent route. */
export function channelRoutesShareConversation(params) {
    const { left, right } = params;
    if (!left || !right) {
        return false;
    }
    if (left.channel !== right.channel ||
        left.target?.to !== right.target?.to ||
        !accountsCompatible(left.accountId, right.accountId)) {
        return false;
    }
    if (left.thread?.id == null || right.thread?.id == null) {
        // Parent route matches any child thread once channel, target, and compatible account match.
        return true;
    }
    return threadIdsEqual(left.thread.id, right.thread.id);
}
/** Exact route comparison for loose target input after SDK boundary normalization. */
export function channelRouteTargetsMatchExact(params) {
    return channelRoutesMatchExact({
        left: normalizeChannelRouteTarget(params.left),
        right: normalizeChannelRouteTarget(params.right),
    });
}
/** Conversation-level route comparison for loose target input after SDK boundary normalization. */
export function channelRouteTargetsShareConversation(params) {
    return channelRoutesShareConversation({
        left: normalizeChannelRouteTarget(params.left),
        right: normalizeChannelRouteTarget(params.right),
    });
}
function isChannelRouteRef(route) {
    return "target" in route || "thread" in route;
}
function normalizeChannelRouteKeyInput(route) {
    if (!route) {
        return undefined;
    }
    return isChannelRouteRef(route)
        ? normalizeChannelRouteRef({
            channel: route.channel,
            to: route.target?.to,
            accountId: route.accountId,
            threadId: route.thread?.id,
        })
        : normalizeChannelRouteTarget(route);
}
/** Builds a compact human-readable route key when channel and target are both present. */
export function channelRouteCompactKey(route) {
    const normalized = normalizeChannelRouteKeyInput(route);
    if (!normalized?.channel || !normalized.target?.to) {
        return undefined;
    }
    return [
        normalized.channel,
        normalized.target.to,
        normalized.accountId ?? "",
        stringifyRouteThreadId(normalized.thread?.id) ?? "",
    ].join("|");
}
