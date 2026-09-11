// Restart request parsing keeps restart sentinel payloads limited to resumable
// session, delivery, thread, and delay fields.
import { MAX_TIMER_TIMEOUT_MS } from "@openclaw/normalization-core/number-coercion";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { stringifyRouteThreadId } from "../../plugin-sdk/channel-route.js";
function parseRestartDeliveryContext(params) {
    const raw = params.deliveryContext;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { deliveryContext: undefined, threadId: undefined };
    }
    const context = raw;
    const deliveryContext = {
        channel: normalizeOptionalString(context.channel),
        to: normalizeOptionalString(context.to),
        accountId: normalizeOptionalString(context.accountId),
    };
    const normalizedContext = deliveryContext.channel || deliveryContext.to || deliveryContext.accountId
        ? deliveryContext
        : undefined;
    const threadId = stringifyRouteThreadId(context.threadId);
    return { deliveryContext: normalizedContext, threadId };
}
// Restart sentinels can resume a channel turn after the gateway comes back.
// Keep only routable delivery fields plus a normalized thread id so malformed
// UI/tool payloads do not leak arbitrary data into the sentinel file.
export function parseRestartRequestParams(params) {
    const sessionKey = normalizeOptionalString(params.sessionKey);
    const { deliveryContext, threadId } = parseRestartDeliveryContext(params);
    const note = normalizeOptionalString(params.note);
    const continuationMessage = normalizeOptionalString(params.continuationMessage);
    const restartDelayMsRaw = params.restartDelayMs;
    const restartDelayMs = typeof restartDelayMsRaw === "number" && Number.isFinite(restartDelayMsRaw)
        ? Math.max(0, Math.floor(restartDelayMsRaw))
        : undefined;
    return { sessionKey, deliveryContext, threadId, note, continuationMessage, restartDelayMs };
}
export function parseTargetedGatewayRestart(value) {
    if (value === undefined) {
        return undefined;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
    }
    const target = value;
    if (typeof target.pid !== "number" ||
        !Number.isSafeInteger(target.pid) ||
        target.pid <= 0 ||
        typeof target.ownerId !== "string" ||
        !target.ownerId.trim() ||
        typeof target.port !== "number" ||
        !Number.isInteger(target.port) ||
        target.port <= 0 ||
        target.port > 65535) {
        return null;
    }
    return {
        pid: target.pid,
        ownerId: target.ownerId.trim(),
        port: target.port,
    };
}
export function parseTargetedGatewayRestartIntent(value, reason) {
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
        return null;
    }
    const raw = (value ?? {});
    const force = raw.force === true;
    const waitMs = typeof raw.waitMs === "number" &&
        Number.isSafeInteger(raw.waitMs) &&
        raw.waitMs >= 0 &&
        raw.waitMs <= MAX_TIMER_TIMEOUT_MS
        ? raw.waitMs
        : undefined;
    if ((raw.force !== undefined && typeof raw.force !== "boolean") ||
        (raw.waitMs !== undefined && waitMs === undefined) ||
        (force && waitMs !== undefined)) {
        return null;
    }
    return {
        ...(reason ? { reason } : {}),
        ...(force ? { force: true } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
    };
}
/**
 * Only the predecessor-bound restart may cross a prepared suspension lease.
 * The live lock target is sufficient: restart drain becomes the stronger owner
 * and explicitly retires the reversible suspension token after delivery.
 */
export function isTargetedNonSafeGatewayRestartRequest(params) {
    if (!isRecord(params) || (params.safe !== undefined && params.safe !== false)) {
        return false;
    }
    const target = parseTargetedGatewayRestart(params.target);
    return (target !== undefined &&
        target !== null &&
        parseTargetedGatewayRestartIntent(params.restartIntent, undefined) !== null);
}
