/** Discovers plugin-declared environment variable names for channel credential setup. */
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { resolvePluginMetadataSnapshot } from "../plugins/plugin-metadata-snapshot.js";
import { appendUniqueEnvVarCandidates } from "../shared/env-var-candidates.js";
/**
 * Resolves plugin-declared channel environment variable names keyed by channel id.
 * The result is deterministic so env-shell docs and prompt snapshots stay stable.
 */
function resolveChannelEnvVars(params) {
    const snapshot = resolvePluginMetadataSnapshot({
        config: params?.config,
        workspaceDir: params?.workspaceDir,
        env: params?.env ?? process.env,
    });
    const candidates = {};
    for (const plugin of snapshot.plugins) {
        const channelId = plugin.packageChannel?.id?.trim();
        const channelEnv = plugin.packageChannel?.configuredState?.env;
        if (!channelId || !channelEnv) {
            continue;
        }
        appendUniqueEnvVarCandidates(candidates, channelId, [
            ...(channelEnv.allOf ?? []),
            ...(channelEnv.anyOf ?? []),
        ]);
    }
    return candidates;
}
/**
 * Returns the declared env var names for one channel id.
 */
export function getChannelEnvVars(channelId, params) {
    const channelEnvVars = resolveChannelEnvVars(params);
    const envVars = Object.hasOwn(channelEnvVars, channelId) ? channelEnvVars[channelId] : undefined;
    return Array.isArray(envVars) ? [...envVars] : [];
}
/**
 * Lists every known channel env var name across installed plugin metadata.
 */
export function listKnownChannelEnvVarNames(params) {
    return uniqueStrings(Object.values(resolveChannelEnvVars(params)).flat());
}
