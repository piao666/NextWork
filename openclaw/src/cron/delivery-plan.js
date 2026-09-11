/** Resolves cron delivery and failure-notification routing from job config. */
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, normalizeOptionalString, normalizeOptionalThreadValue, } from "@openclaw/normalization-core/string-coerce";
import { resolveTargetPrefixedChannel } from "../infra/outbound/channel-target-prefix.js";
import { normalizeMessageChannel } from "../utils/message-channel-core.js";
import { shouldDefaultCronDeliveryToAnnounce } from "./delivery-defaults.js";
/** Returns whether a delivery plan names a concrete channel, recipient, thread, or account. */
export function hasExplicitCronDeliveryTarget(plan) {
    return Boolean((plan.channel && plan.channel !== "last") || plan.to || plan.threadId != null || plan.accountId);
}
function normalizeChannel(value) {
    const trimmed = normalizeOptionalLowercaseString(value);
    if (!trimmed) {
        return undefined;
    }
    return normalizeMessageChannel(trimmed);
}
function normalizeThreadIdentity(value) {
    const normalized = normalizeOptionalThreadValue(value);
    return normalized == null ? undefined : String(normalized);
}
function resolveAnnounceChannel(params) {
    if (params.channel && params.channel !== "last") {
        return params.channel;
    }
    // A prefixed recipient like "slack:C123" is enough to infer the channel when
    // the cron config intentionally leaves channel at "last" or unset.
    return (resolveTargetPrefixedChannel(params.to) ??
        params.channel ??
        "last");
}
/** Resolves primary delivery config into the runtime mode/channel/target plan. */
export function resolveCronDeliveryPlan(job) {
    const delivery = job.delivery;
    const hasDelivery = delivery && typeof delivery === "object";
    const rawMode = hasDelivery ? delivery.mode : undefined;
    const normalizedMode = typeof rawMode === "string" ? normalizeLowercaseStringOrEmpty(rawMode) : rawMode;
    const mode = normalizedMode === "announce"
        ? "announce"
        : normalizedMode === "webhook"
            ? "webhook"
            : normalizedMode === "none"
                ? "none"
                : normalizedMode === "deliver"
                    ? "announce"
                    : undefined;
    const deliveryChannel = normalizeChannel(delivery?.channel);
    const deliveryTo = normalizeOptionalString(delivery?.to);
    const deliveryThreadId = normalizeOptionalThreadValue(delivery?.threadId);
    const to = deliveryTo;
    const deliveryAccountId = normalizeOptionalString(delivery?.accountId);
    if (hasDelivery) {
        const resolvedMode = mode ?? "announce";
        const channel = resolvedMode === "announce"
            ? resolveAnnounceChannel({ channel: deliveryChannel, to })
            : deliveryChannel;
        return {
            mode: resolvedMode,
            channel: resolvedMode === "webhook" ? undefined : channel,
            to,
            threadId: resolvedMode === "webhook" ? undefined : deliveryThreadId,
            accountId: deliveryAccountId,
            source: "delivery",
            requested: resolvedMode === "announce",
        };
    }
    // Isolated/current/session output jobs default to announce delivery so their
    // result reaches the initiating session unless the job opts out. Keep this
    // aligned with create-time normalization and direct service callers.
    const resolvedMode = job.payload &&
        job.sessionTarget &&
        shouldDefaultCronDeliveryToAnnounce({
            payloadKind: job.payload.kind,
            sessionTarget: job.sessionTarget,
        })
        ? "announce"
        : "none";
    return {
        mode: resolvedMode,
        channel: resolvedMode === "announce" ? "last" : undefined,
        to: undefined,
        threadId: undefined,
        source: "delivery",
        requested: resolvedMode === "announce",
    };
}
function normalizeFailureMode(value) {
    const trimmed = normalizeOptionalLowercaseString(value);
    if (trimmed === "announce" || trimmed === "webhook") {
        return trimmed;
    }
    return undefined;
}
/** Resolves job-level failure notification routing layered over global defaults. */
export function resolveFailureDestination(job, globalConfig, jobAlertRoute) {
    const delivery = job.delivery;
    const jobFailureDest = delivery?.failureDestination;
    let channel;
    let to;
    let accountId;
    let mode;
    if (globalConfig) {
        channel = normalizeChannel(globalConfig.channel);
        to = normalizeOptionalString(globalConfig.to);
        accountId = normalizeOptionalString(globalConfig.accountId);
        mode = normalizeFailureMode(globalConfig.mode);
    }
    // Apply the delivery override first, then the job's failureAlert route. This
    // is the canonical route layering used by mutation validation and finalization.
    for (const routeOverride of [jobFailureDest, jobAlertRoute]) {
        if (!routeOverride || typeof routeOverride !== "object") {
            continue;
        }
        const overrideTo = normalizeOptionalString(routeOverride.to);
        const explicitOverrideChannel = normalizeChannel(routeOverride.channel);
        const overrideChannel = explicitOverrideChannel ??
            (overrideTo
                ? resolveTargetPrefixedChannel(overrideTo)
                : undefined);
        const overrideAccountId = normalizeOptionalString(routeOverride.accountId);
        const overrideMode = normalizeFailureMode(routeOverride.mode);
        const hasChannelField = Object.hasOwn(routeOverride, "channel");
        const hasToField = Object.hasOwn(routeOverride, "to");
        const hasAccountIdField = Object.hasOwn(routeOverride, "accountId");
        const hasModeField = Object.hasOwn(routeOverride, "mode");
        const hasExplicitTo = hasToField && overrideTo !== undefined;
        const globalChannel = resolveAnnounceChannel({ channel, to });
        if (hasChannelField || (overrideChannel && overrideTo)) {
            channel = overrideChannel;
            if (overrideChannel && overrideChannel !== globalChannel) {
                // Targets and accounts belong to the channel that supplied them.
                if (!hasToField) {
                    to = undefined;
                }
                if (!hasAccountIdField) {
                    accountId = undefined;
                }
            }
        }
        if (hasToField) {
            to = overrideTo;
        }
        if (hasAccountIdField) {
            accountId = overrideAccountId;
        }
        // Naming a channel makes this an announce route even when mode is omitted;
        // inheriting webhook here would reinterpret the chat target as a URL.
        const overrideImpliesAnnounce = !hasModeField && overrideChannel !== undefined;
        if (hasModeField || overrideImpliesAnnounce) {
            const effectiveOverrideMode = overrideImpliesAnnounce ? "announce" : overrideMode;
            const globalMode = mode ?? "announce";
            const resolvedOverrideMode = effectiveOverrideMode ?? "announce";
            if (globalMode !== resolvedOverrideMode) {
                // Chat targets and accounts cannot be reused as webhook routing, or vice versa.
                if (!hasChannelField) {
                    channel = undefined;
                }
                if (!hasExplicitTo) {
                    to = undefined;
                }
                if (!hasAccountIdField) {
                    accountId = undefined;
                }
            }
            mode = effectiveOverrideMode;
        }
    }
    const jobAlertOnlySelectsMode = jobAlertRoute?.mode !== undefined &&
        jobAlertRoute.channel === undefined &&
        jobAlertRoute.to === undefined &&
        jobAlertRoute.accountId === undefined;
    if (!channel && !to && !accountId && (!mode || jobAlertOnlySelectsMode)) {
        return null;
    }
    const resolvedMode = mode ?? "announce";
    if (resolvedMode === "webhook" && !to) {
        // Webhook failure destinations are only useful with a concrete URL/target.
        return null;
    }
    const result = {
        mode: resolvedMode,
        channel: resolvedMode === "announce" ? resolveAnnounceChannel({ channel, to }) : undefined,
        to,
        accountId,
    };
    if (delivery && isSameDeliveryTarget(delivery, result)) {
        // Avoid sending the same failure text through the primary delivery route twice.
        return null;
    }
    return result;
}
function isSameDeliveryTarget(delivery, failurePlan) {
    const primaryMode = delivery.mode ?? "announce";
    if (primaryMode === "none") {
        return false;
    }
    const primaryTo = normalizeOptionalString(delivery.to);
    const primaryAccountId = normalizeOptionalString(delivery.accountId);
    const primaryThreadId = normalizeThreadIdentity(delivery.threadId);
    if (failurePlan.mode === "webhook") {
        return primaryMode === "webhook" && primaryTo === failurePlan.to;
    }
    const primaryChannelNormalized = resolveAnnounceChannel({
        channel: normalizeChannel(delivery.channel),
        to: primaryTo,
    });
    const failureChannelNormalized = failurePlan.channel ?? "last";
    return (failureChannelNormalized === primaryChannelNormalized &&
        failurePlan.to === primaryTo &&
        failurePlan.accountId === primaryAccountId &&
        primaryThreadId === undefined);
}
