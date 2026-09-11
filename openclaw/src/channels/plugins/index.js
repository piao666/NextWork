// Runtime channel-plugin entrypoint for registry and config matching helpers.
// Keep plugin-facing type exports narrow; broader SDK barrels live elsewhere.
export { getChannelPlugin, getLoadedChannelPlugin, getLoadedChannelPluginOrigin, listChannelPlugins, normalizeChannelId, resolveChannelPluginRegistration, } from "./registry.js";
export { applyChannelMatchMeta, buildChannelKeyCandidates, normalizeChannelSlug, resolveChannelEntryMatch, resolveChannelEntryMatchWithFallback, resolveChannelMatchConfig, resolveNestedAllowlistDecision, } from "./channel-config.js";
export { formatAllowlistMatchMeta, } from "../allowlist-match.js";
export { resolveChannelApprovalAdapter, resolveChannelApprovalCapability } from "./approvals.js";
