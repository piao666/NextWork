// Outbound delivery formatting produces human CLI summaries for direct and
// gateway send results.
import { findChatChannelMeta } from "../../channels/chat-meta.js";
import { getChannelPlugin } from "../../channels/plugins/index.js";
import { normalizeChatChannelId } from "../../channels/registry.js";
const resolveChannelLabel = (channel) => {
    const pluginLabel = getChannelPlugin(channel)?.meta.label;
    if (pluginLabel) {
        return pluginLabel;
    }
    // Some legacy chat channels are not plugins; keep their human labels for CLI output.
    const normalized = normalizeChatChannelId(channel);
    if (normalized) {
        return findChatChannelMeta(normalized)?.label ?? channel;
    }
    return channel;
};
/**
 * Formats the human-readable direct delivery summary for CLI output.
 */
export function formatOutboundDeliverySummary(channel, result, opts) {
    const action = opts?.action ?? "Sent";
    if (!result) {
        return `✅ ${action} via ${resolveChannelLabel(channel)}. Message ID: unknown`;
    }
    const label = resolveChannelLabel(result.channel);
    const base = `✅ ${action} via ${label}. Message ID: ${result.messageId}`;
    if (result.target) {
        return `${base} (${result.target.kind} ${result.target.id})`;
    }
    return base;
}
/**
 * Formats the human-readable gateway delivery summary for CLI output.
 */
export function formatGatewaySummary(params) {
    const action = params.action ?? "Sent";
    const channelSuffix = params.channel ? ` (${params.channel})` : "";
    const messageId = params.messageId ?? "unknown";
    return `✅ ${action} via gateway${channelSuffix}. Message ID: ${messageId}`;
}
