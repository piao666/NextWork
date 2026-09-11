import { createSubsystemLogger } from "../logging/subsystem.js";
import { createLazyPromiseLoader } from "../shared/lazy-runtime.js";
import { deliveryContextFromSession } from "../utils/delivery-context.shared.js";
import { isDeliverableMessageChannel, normalizeMessageChannel } from "../utils/message-channel.js";
import { formatSingleUnitDuration } from "./format-time/format-duration-internal.js";
import { pruneMapToMaxSize } from "./map-size.js";
import { buildOutboundSessionContext } from "./outbound/session-context.js";
import { enqueueSystemEvent } from "./system-events.js";
// Bound process-lifetime dedupe while keeping several agents' default 500-session
// windows resident. Eviction can re-emit one warning for an old session.
const MAX_WARNED_CONTEXTS = 4096;
const warnedContexts = new Map();
function shouldSuppressWarning(sessionKey, contextKey) {
    const duplicate = warnedContexts.get(sessionKey) === contextKey;
    // Refresh insertion order even for suppressed duplicates; otherwise active sessions
    // become eviction candidates and can receive repeated warnings under key churn.
    warnedContexts.delete(sessionKey);
    warnedContexts.set(sessionKey, contextKey);
    pruneMapToMaxSize(warnedContexts, MAX_WARNED_CONTEXTS);
    return duplicate;
}
const log = createSubsystemLogger("session-maintenance-warning");
const messageRuntimeLoader = createLazyPromiseLoader(() => import("../channels/message/runtime.js"), { cacheRejections: true });
const loadDeliverRuntime = messageRuntimeLoader.load;
function shouldSendWarning() {
    return process.env.NODE_ENV !== "test";
}
function buildWarningContext(params) {
    const { warning } = params;
    return [
        warning.activeSessionKey,
        warning.pruneAfterMs,
        warning.maxEntries,
        warning.wouldPrune ? "prune" : "",
        warning.wouldCap ? "cap" : "",
    ]
        .filter(Boolean)
        .join("|");
}
function buildWarningText(warning) {
    const reasons = [];
    if (warning.wouldPrune) {
        reasons.push(`older than ${formatSingleUnitDuration(warning.pruneAfterMs, true)}`);
    }
    if (warning.wouldCap) {
        reasons.push(`not in the most recent ${warning.maxEntries} sessions`);
    }
    const reasonText = reasons.length > 0 ? reasons.join(" and ") : "over maintenance limits";
    return (`⚠️ Session maintenance warning: this active session would be evicted (${reasonText}). ` +
        `Maintenance is set to warn-only, so nothing was reset. ` +
        `To enforce cleanup, set \`session.maintenance.mode: "enforce"\` or increase the limits.`);
}
function resolveWarningDeliveryTarget(entry) {
    const context = deliveryContextFromSession(entry);
    const channel = context?.channel
        ? (normalizeMessageChannel(context.channel) ?? context.channel)
        : undefined;
    return {
        channel: channel && isDeliverableMessageChannel(channel) ? channel : undefined,
        to: context?.to,
        accountId: context?.accountId,
        threadId: context?.threadId,
    };
}
/** Deliver or enqueue a warn-only session maintenance notification. */
export async function deliverSessionMaintenanceWarning(params) {
    if (!shouldSendWarning()) {
        return;
    }
    const contextKey = buildWarningContext(params);
    // Dedupe by effective warning context so repeated maintenance scans do not
    // spam the same session, but changed limits still produce a fresh warning.
    if (shouldSuppressWarning(params.sessionKey, contextKey)) {
        return;
    }
    const text = buildWarningText(params.warning);
    const target = resolveWarningDeliveryTarget(params.entry);
    if (!target.channel || !target.to) {
        enqueueSystemEvent(text, { sessionKey: params.sessionKey });
        return;
    }
    const channel = normalizeMessageChannel(target.channel) ?? target.channel;
    if (!isDeliverableMessageChannel(channel)) {
        enqueueSystemEvent(text, { sessionKey: params.sessionKey });
        return;
    }
    try {
        const { sendDurableMessageBatchCore } = await loadDeliverRuntime();
        const outboundSession = buildOutboundSessionContext({
            cfg: params.cfg,
            sessionKey: params.sessionKey,
        });
        const send = await sendDurableMessageBatchCore({
            cfg: params.cfg,
            channel,
            to: target.to,
            accountId: target.accountId,
            threadId: target.threadId,
            payloads: [{ text }],
            session: outboundSession,
        });
        if (send.status === "failed" || send.status === "partial_failed") {
            throw send.error;
        }
    }
    catch (err) {
        log.warn(`Failed to deliver session maintenance warning: ${String(err)}`);
        enqueueSystemEvent(text, { sessionKey: params.sessionKey });
    }
}
