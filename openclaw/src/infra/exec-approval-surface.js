// Resolves native approval support for the initiating channel surface.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getChannelPlugin, listChannelPlugins, resolveChannelApprovalCapability, } from "../channels/plugins/index.js";
import { getRuntimeConfig } from "../config/config.js";
import { INTERNAL_MESSAGE_CHANNEL, isDeliverableMessageChannel, normalizeMessageChannel, } from "../utils/message-channel.js";
function labelForChannel(channel) {
    if (channel === "tui") {
        return "terminal UI";
    }
    if (channel === INTERNAL_MESSAGE_CHANNEL) {
        return "Web UI";
    }
    return (getChannelPlugin(channel ?? "")?.meta.label ??
        (channel ? channel[0]?.toUpperCase() + channel.slice(1) : "this platform"));
}
function hasNativeExecApprovalCapability(channel) {
    const capability = resolveChannelApprovalCapability(getChannelPlugin(channel ?? ""));
    if (!capability?.native) {
        return false;
    }
    return Boolean(capability.getExecInitiatingSurfaceState || capability.getActionAvailabilityState);
}
/** Resolves whether exec approvals can be handled on the initiating surface. */
export function resolveExecApprovalInitiatingSurfaceState(params) {
    return resolveApprovalInitiatingSurfaceState({ ...params, approvalKind: "exec" });
}
/** Resolves whether approvals of a given kind can be handled on the initiating surface. */
export function resolveApprovalInitiatingSurfaceState(params) {
    const channel = normalizeMessageChannel(params.channel);
    const channelLabel = labelForChannel(channel);
    const accountId = normalizeOptionalString(params.accountId);
    if (!channel || channel === INTERNAL_MESSAGE_CHANNEL || channel === "tui") {
        return { kind: "enabled", channel, channelLabel, accountId };
    }
    const cfg = params.cfg ?? getRuntimeConfig();
    const capability = resolveChannelApprovalCapability(getChannelPlugin(channel));
    // Prefer the exec-specific hook, then the generic approval hook, before
    // falling back to basic deliverability for channels without native state.
    const state = (params.approvalKind === "exec"
        ? capability?.getExecInitiatingSurfaceState?.({
            cfg,
            accountId: params.accountId,
            action: "approve",
        })
        : undefined) ??
        capability?.getActionAvailabilityState?.({
            cfg,
            accountId: params.accountId,
            action: "approve",
            approvalKind: params.approvalKind,
        });
    if (state) {
        return { ...state, channel, channelLabel, accountId };
    }
    if (isDeliverableMessageChannel(channel)) {
        return { kind: "enabled", channel, channelLabel, accountId };
    }
    return { kind: "unsupported", channel, channelLabel, accountId };
}
/** Returns whether a channel can present native exec approval UI. */
export function supportsNativeExecApprovalClient(channel) {
    const normalized = normalizeMessageChannel(channel);
    if (!normalized || normalized === INTERNAL_MESSAGE_CHANNEL || normalized === "tui") {
        return true;
    }
    return hasNativeExecApprovalCapability(normalized);
}
/** Lists native exec approval client labels for reply guidance. */
export function listNativeExecApprovalClientLabels(params) {
    const excludeChannel = normalizeMessageChannel(params?.excludeChannel);
    return listChannelPlugins()
        .filter((plugin) => plugin.id !== excludeChannel)
        .filter((plugin) => hasNativeExecApprovalCapability(plugin.id))
        .map((plugin) => normalizeOptionalString(plugin.meta.label))
        .filter((label) => Boolean(label))
        .toSorted((a, b) => a.localeCompare(b));
}
function describeNativeApprovalClientSetup(params, approvalKind) {
    const channel = normalizeMessageChannel(params.channel);
    if (!channel || channel === INTERNAL_MESSAGE_CHANNEL || channel === "tui") {
        return null;
    }
    const channelLabel = normalizeOptionalString(params.channelLabel) ?? labelForChannel(channel);
    const accountId = normalizeOptionalString(params.accountId);
    const capability = resolveChannelApprovalCapability(getChannelPlugin(channel));
    const setupParams = { channel, channelLabel, accountId };
    return approvalKind === "exec"
        ? (capability?.describeExecApprovalSetup?.(setupParams) ?? null)
        : (capability?.describePluginApprovalSetup?.(setupParams) ?? null);
}
/** Returns channel-specific setup guidance for native exec approvals, when available. */
export function describeNativeExecApprovalClientSetup(params) {
    return describeNativeApprovalClientSetup(params, "exec");
}
/** Returns channel-specific setup guidance for native plugin approvals, when available. */
export function describeNativePluginApprovalClientSetup(params) {
    return describeNativeApprovalClientSetup(params, "plugin");
}
