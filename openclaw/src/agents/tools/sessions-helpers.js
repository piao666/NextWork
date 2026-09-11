import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getRuntimeConfig } from "../../config/config.js";
import { parseRawSessionConversationRef } from "../../sessions/session-key-utils.js";
/**
 * Shared session-tool data shapes and classification helpers.
 *
 * Keeps list/send/status tools aligned on rows, visibility context, and compact kind/channel labels.
 */
import { createAgentToAgentPolicy, resolveEffectiveSessionToolsVisibility, resolveSandboxedSessionToolContext, } from "./sessions-access.js";
export { createSessionVisibilityRowChecker, formatSessionToolAccessDenial, recordSessionToolActionFact, resolveEffectiveSessionToolsVisibility, resolveSandboxedSessionToolContext, resolveSessionToolAccess, } from "./sessions-access.js";
export { resolveCurrentSessionClientAlias, resolveDisplaySessionKey, resolveInternalSessionKey, resolveMainSessionAlias, resolveSessionReference, resolveVisibleSessionReference, isExpectedSessionLookupMiss, shouldResolveSessionIdInput, } from "./sessions-resolution.js";
/** Coarse session kind used by session list/status tools. */
export const SESSION_LIST_KINDS = ["main", "group", "cron", "hook", "node", "other"];
const SESSION_KIND_BY_CLASSIFICATION = {
    main: "main",
    global: "main",
    group: "group",
    channel: "group",
    cron: "cron",
    hook: "hook",
    node: "node",
};
/** Resolves config plus sandbox visibility context for a session tool call. */
export function resolveSessionToolContext(opts) {
    const cfg = opts?.config ?? getRuntimeConfig();
    return {
        cfg,
        a2aPolicy: createAgentToAgentPolicy(cfg),
        sessionVisibility: resolveEffectiveSessionToolsVisibility({
            cfg,
            sandboxed: opts?.sandboxed === true,
        }),
        ...resolveSandboxedSessionToolContext({
            cfg,
            agentSessionKey: opts?.agentSessionKey,
            requesterAgentId: opts?.requesterAgentIdOverride ?? opts?.agentId,
            sandboxed: opts?.sandboxed,
        }),
    };
}
/** Projects the Gateway's authoritative classification into the tool's coarse kinds. */
export function classifySessionListKind(params) {
    if (params.classification === "thread") {
        return params.peerKind === "group" || params.peerKind === "channel" ? "group" : "other";
    }
    return SESSION_KIND_BY_CLASSIFICATION[params.classification] ?? "other";
}
/** Derives the best channel label for a session row. */
export function deriveChannel(params) {
    if (params.kind === "cron" || params.kind === "hook" || params.kind === "node") {
        return "internal";
    }
    const channel = normalizeOptionalString(params.channel ?? undefined);
    if (channel) {
        return channel;
    }
    const lastChannel = normalizeOptionalString(params.lastChannel ?? undefined);
    if (lastChannel) {
        return lastChannel;
    }
    return parseRawSessionConversationRef(params.key)?.channel ?? "unknown";
}
