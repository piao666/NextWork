// Normalizes channel capability metadata from config and plugin manifests.
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { normalizeAnyChannelId } from "../channels/registry.js";
import { resolveAccountEntry } from "../routing/account-lookup.js";
import { normalizeAccountId } from "../routing/session-key.js";
const isStringArray = (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string");
function normalizeCapabilities(capabilities) {
    // Handle object-format capabilities (e.g., { inlineButtons: "dm" }) gracefully.
    // Channel-specific handlers (like resolveTelegramInlineButtonsScope) process these separately.
    if (!isStringArray(capabilities)) {
        return undefined;
    }
    const normalized = normalizeStringEntries(capabilities);
    return normalized.length > 0 ? normalized : undefined;
}
/** Resolves normalized string capabilities for a channel/account config pair. */
export function resolveChannelCapabilities(params) {
    const cfg = params.cfg;
    const channel = normalizeAnyChannelId(params.channel);
    if (!cfg || !channel) {
        return undefined;
    }
    const channelsConfig = cfg.channels;
    const channelConfig = channelsConfig?.[channel];
    if (!channelConfig) {
        return undefined;
    }
    const normalizedAccountId = normalizeAccountId(params.accountId);
    const accounts = channelConfig.accounts;
    const accountConfig = accounts && typeof accounts === "object"
        ? resolveAccountEntry(accounts, normalizedAccountId)
        : undefined;
    // Account capabilities override channel capabilities; empty/object account values fall back.
    return (normalizeCapabilities(accountConfig?.capabilities) ??
        normalizeCapabilities(channelConfig.capabilities));
}
