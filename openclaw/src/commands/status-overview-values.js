// Small value formatters for status overview rows.
// These helpers keep terse row text consistent between compact and full status reports.
function countActiveStatusAgents(params) {
    const activeThresholdMs = params.activeThresholdMs ?? 10 * 60000;
    // "Active" means a recent session update, not merely a configured agent.
    return params.agentStatus.agents.filter((agent) => agent.lastActiveAgeMs != null && agent.lastActiveAgeMs <= activeThresholdMs).length;
}
/** Formats the status-all agents overview cell. */
export function buildStatusAllAgentsValue(params) {
    const activeAgents = countActiveStatusAgents(params);
    return `${params.agentStatus.agents.length} total · ${params.agentStatus.bootstrapPendingCount} bootstrapping · ${activeAgents} active · ${params.agentStatus.totalSessions} sessions`;
}
/** Formats the secrets diagnostics count for overview output. */
export function buildStatusSecretsValue(count) {
    return count > 0 ? `${count} diagnostic${count === 1 ? "" : "s"}` : "none";
}
/** Formats queued system-event count for overview output. */
export function buildStatusEventsValue(params) {
    return params.queuedSystemEvents.length > 0
        ? `${params.queuedSystemEvents.length} queued`
        : "none";
}
/** Formats whether deep probe data was collected. */
export function buildStatusProbesValue(params) {
    return params.health ? params.ok("enabled") : params.muted("skipped (use --deep)");
}
/** Formats plugin compatibility notices as a compact count by notice and plugin. */
export function buildStatusPluginCompatibilityValue(params) {
    if (params.notices.length === 0) {
        return params.ok("none");
    }
    const pluginCount = new Set(params.notices.map((notice) => notice.pluginId ?? notice.plugin ?? "")).size;
    return params.warn(`${params.notices.length} notice${params.notices.length === 1 ? "" : "s"} · ${pluginCount} plugin${pluginCount === 1 ? "" : "s"}`);
}
/** Formats active session count, default model/context, and backing store summary. */
export function buildStatusSessionsOverviewValue(params) {
    const defaultCtx = params.sessions.defaults.contextTokens
        ? ` (${params.formatKTokens(params.sessions.defaults.contextTokens)} ctx)`
        : "";
    const storeLabel = params.sessions.paths.length > 1
        ? `${params.sessions.paths.length} stores`
        : (params.sessions.paths[0] ?? "unknown");
    return `${params.sessions.count} active · default ${params.sessions.defaults.model ?? "unknown"}${defaultCtx} · ${storeLabel}`;
}
