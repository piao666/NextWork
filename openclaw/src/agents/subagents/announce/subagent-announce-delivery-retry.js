/**
 * Retry and error policy for subagent announcement delivery.
 */
import { clampTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { isFastTestRuntimeEnv } from "../../../infra/env.js";
import { isOutboundDeliveryError, isPlatformMessageRejectedError, } from "../../../infra/outbound/deliver-types.js";
import { defaultRuntime } from "../../../runtime.js";
import { isFailoverError } from "../../failover-error.js";
const DEFAULT_SUBAGENT_ANNOUNCE_TIMEOUT_MS = 120000;
export class SourceOwnerChangedError extends Error {
    constructor() {
        super("subagent source lifecycle changed before completion delivery");
        this.name = "SourceOwnerChangedError";
    }
}
export function sourceOwnerChangedResult() {
    return {
        delivered: false,
        path: "none",
        reason: "source_owner_changed",
        error: "subagent source lifecycle changed before completion delivery",
        terminal: true,
        disposition: "intentional_non_delivery",
    };
}
export function resolveSubagentAnnounceTimeoutMs(cfg) {
    const configured = cfg.agents?.defaults?.subagents?.announceTimeoutMs;
    return clampTimerTimeoutMs(configured) ?? DEFAULT_SUBAGENT_ANNOUNCE_TIMEOUT_MS;
}
export function summarizeDeliveryError(error) {
    if (error instanceof Error) {
        return error.message || "error";
    }
    if (typeof error === "string") {
        return error;
    }
    if (error === undefined || error === null) {
        return "unknown error";
    }
    try {
        return JSON.stringify(error);
    }
    catch {
        return "error";
    }
}
const TRANSIENT_ANNOUNCE_DELIVERY_ERROR_PATTERNS = [
    /\berrorcode=unavailable\b/i,
    /\bstatus\s*[:=]\s*"?unavailable\b/i,
    /\bUNAVAILABLE\b/,
    /no active .* listener/i,
    /gateway not connected/i,
    /gateway closed \(1006/i,
    /gateway timeout/i,
    /\b(econnreset|econnrefused|etimedout|enotfound|ehostunreach|network error)\b/i,
];
const WRITER_CLAIM_REBOUND_ANNOUNCE_RE = /session writer claim changed before transcript persistence/i;
const PERMANENT_ANNOUNCE_DELIVERY_ERROR_PATTERNS = [
    /unsupported channel/i,
    /unknown channel/i,
    /chat not found/i,
    /user not found/i,
    /bot.*not.*member/i,
    /bot was blocked by the user/i,
    /forbidden: bot was kicked/i,
    /recipient is not a valid/i,
    /outbound not configured for channel/i,
    WRITER_CLAIM_REBOUND_ANNOUNCE_RE,
];
export function isWriterClaimReboundAnnounceError(error) {
    return Boolean((error &&
        typeof error === "object" &&
        error.name === "SessionTranscriptWriterClaimReboundError") ||
        WRITER_CLAIM_REBOUND_ANNOUNCE_RE.test(summarizeDeliveryError(error)));
}
const ANNOUNCE_ERROR_CHAIN_KEYS = ["cause", "error", "reason"];
function isAnnounceErrorRecord(error) {
    return Boolean(error && typeof error === "object");
}
function hasAnnounceErrorMatch(error, matches, seen = new Set()) {
    if (matches(error)) {
        return true;
    }
    if (!isAnnounceErrorRecord(error)) {
        return false;
    }
    if (seen.has(error)) {
        return false;
    }
    seen.add(error);
    return ANNOUNCE_ERROR_CHAIN_KEYS.some((key) => hasAnnounceErrorMatch(error[key], matches, seen));
}
function hasWriterClaimReboundAnnounceError(error) {
    return hasAnnounceErrorMatch(error, isWriterClaimReboundAnnounceError);
}
function isTransientFailoverAnnounceError(error) {
    return (isFailoverError(error) && (error.reason === "overloaded" || (error.attempts?.length ?? 0) > 0));
}
function isPermanentNonWriterAnnounceError(error) {
    return hasAnnounceErrorMatch(error, (candidate) => isPlatformMessageRejectedError(candidate) ||
        (!isWriterClaimReboundAnnounceError(candidate) &&
            PERMANENT_ANNOUNCE_DELIVERY_ERROR_PATTERNS.some((pattern) => pattern.test(summarizeDeliveryError(candidate)))));
}
function isTransientAnnounceDeliveryError(error) {
    // Any committed platform send makes another attempt a possible duplicate;
    // permanent owner rejections also override transient-looking wrapped causes.
    if (hasAnnounceSendEvidence(error) || isPermanentNonWriterAnnounceError(error)) {
        return false;
    }
    if (hasWriterClaimReboundAnnounceError(error)) {
        return true;
    }
    return hasAnnounceErrorMatch(error, (candidate) => {
        if (isTransientFailoverAnnounceError(candidate)) {
            return true;
        }
        const message = summarizeDeliveryError(candidate);
        if (candidate &&
            typeof candidate === "object" &&
            candidate.gatewayCode === "UNAVAILABLE" &&
            /cron run continuation/i.test(message)) {
            return true;
        }
        return TRANSIENT_ANNOUNCE_DELIVERY_ERROR_PATTERNS.some((pattern) => pattern.test(message));
    });
}
export function isPermanentAnnounceDeliveryError(error) {
    return isPermanentNonWriterAnnounceError(error) || hasWriterClaimReboundAnnounceError(error);
}
export function isIncompleteAnnounceAgentResultError(error) {
    const message = summarizeDeliveryError(error);
    return /(?:incomplete terminal response|code=incomplete_result)\b/i.test(message);
}
function hasDirectAnnounceSendEvidence(error) {
    if (isOutboundDeliveryError(error) && error.sentBeforeError) {
        return true;
    }
    if (!isAnnounceErrorRecord(error)) {
        return false;
    }
    return error.sentBeforeError === true || error.visibleReplySent === true;
}
export function hasAnnounceSendEvidence(error) {
    return hasAnnounceErrorMatch(error, hasDirectAnnounceSendEvidence);
}
export async function waitForAnnounceRetryDelay(ms, signal) {
    if (ms <= 0) {
        return;
    }
    if (!signal) {
        await new Promise((resolve) => {
            setTimeout(resolve, ms);
        });
        return;
    }
    if (signal.aborted) {
        return;
    }
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}
function resolveDirectAnnounceTransientRetryDelaysMs() {
    return isFastTestRuntimeEnv() ? [8, 16, 32] : [5000, 10000, 20000];
}
export async function runAnnounceDeliveryWithRetry(params) {
    const retryDelaysMs = resolveDirectAnnounceTransientRetryDelaysMs();
    for (const [retryIndex, delayMs] of retryDelaysMs.entries()) {
        if (params.isAttemptAllowed?.() === false) {
            throw new SourceOwnerChangedError();
        }
        if (params.signal?.aborted) {
            throw new Error("announce delivery aborted");
        }
        try {
            return await params.run();
        }
        catch (err) {
            if (!isTransientAnnounceDeliveryError(err) || params.signal?.aborted) {
                throw err;
            }
            if (params.isAttemptAllowed?.() === false) {
                throw new SourceOwnerChangedError();
            }
            const nextAttempt = retryIndex + 2;
            const maxAttempts = retryDelaysMs.length + 1;
            defaultRuntime.log(`[warn] Subagent announce ${params.operation} transient failure, retrying ${nextAttempt}/${maxAttempts} in ${Math.round(delayMs / 1000)}s: ${summarizeDeliveryError(err)}`);
            await waitForAnnounceRetryDelay(delayMs, params.signal);
        }
    }
    if (params.signal?.aborted) {
        throw new Error("announce delivery aborted");
    }
    if (params.isAttemptAllowed?.() === false) {
        throw new SourceOwnerChangedError();
    }
    return await params.run();
}
