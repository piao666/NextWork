import { isDeepStrictEqual } from "node:util";
import { matchesAgentLifecycleBinding } from "../agents/agent-lifecycle-registry.js";
import { listAgentIds, resolveAgentConfig } from "../agents/agent-scope.js";
import { resolveConfiguredGitHubToolIdentity } from "../agents/github-tool-identity.js";
export const DEVICE_MAX_LIFETIME_SECONDS = 15 * 60;
export const DEVICE_MAX_POLL_INTERVAL_SECONDS = 60;
export const REFRESH_SKEW_MS = 10 * 60000;
export const MAINTENANCE_INTERVAL_MS = 60000;
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 31000;
export const defaultGitAuthor = (account) => ({
    name: account.login,
    email: `${account.accountId}+${account.login}@users.noreply.github.com`,
});
export function identityStillSelected(config, location, expected) {
    const current = resolveConfiguredGitHubToolIdentity({ config, ...location });
    return isDeepStrictEqual(current ?? null, expected);
}
export function authorizationStillOwned(config, record) {
    return (identityStillSelected(config, record, record.expectedIdentity) &&
        (record.scope === "system" ||
            (record.agentLifecycleBinding !== undefined &&
                matchesAgentLifecycleBinding(config, record.agentLifecycleBinding))));
}
export function configuredOAuthIdentities(config) {
    const identities = [];
    const system = config.tools?.github;
    if (system?.kind === "oauth") {
        identities.push({
            scope: "system",
            agentId: "system",
            identity: { ...system, kind: "oauth" },
        });
    }
    for (const agentId of listAgentIds(config).toSorted()) {
        const identity = resolveAgentConfig(config, agentId)?.tools?.github;
        if (identity?.kind === "oauth") {
            identities.push({ scope: "agent", agentId, identity: { ...identity, kind: "oauth" } });
        }
    }
    return identities;
}
export function currentIdentityForRecord(config, record) {
    return resolveConfiguredGitHubToolIdentity({ config, ...record });
}
