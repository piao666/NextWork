// Resolves context visibility policy for accounts and sessions.
import { resolveAccountEntry } from "../routing/account-lookup.js";
import { normalizeAccountId } from "../routing/session-key.js";
/** Reads the global channel default supplemental context visibility mode. */
export function resolveDefaultContextVisibility(cfg) {
    return cfg.channels?.defaults?.contextVisibility;
}
/** Resolves supplemental context visibility using explicit, account, channel, default precedence. */
export function resolveChannelContextVisibilityMode(params) {
    if (params.configuredContextVisibility) {
        return params.configuredContextVisibility;
    }
    const channelConfig = params.cfg.channels?.[params.channel];
    const accountId = normalizeAccountId(params.accountId);
    const accountMode = resolveAccountEntry(channelConfig?.accounts, accountId)?.contextVisibility;
    // Preserve the public precedence order: adapter override, account override,
    // channel override, global default, then permissive legacy default.
    return (accountMode ??
        channelConfig?.contextVisibility ??
        resolveDefaultContextVisibility(params.cfg) ??
        "all");
}
