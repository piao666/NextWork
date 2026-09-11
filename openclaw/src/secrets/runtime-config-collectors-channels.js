/** Collects channel contract secret assignments during runtime preparation. */
import { getBootstrapChannelSecrets } from "../channels/plugins/bootstrap-registry.js";
import { loadChannelSecretContractApi } from "./channel-contract-api.js";
/** Collects SecretRef assignments declared by active channel/plugin channel contracts. */
export function collectChannelConfigAssignments(params) {
    const channelIds = Object.keys(params.config.channels ?? {});
    if (channelIds.length === 0) {
        return;
    }
    for (const channelId of channelIds) {
        const contract = loadChannelSecretContractApi({
            channelId,
            config: params.config,
            env: params.context.env,
            loadablePluginOrigins: params.loadablePluginOrigins,
        });
        const collectRuntimeConfigAssignments = contract?.collectRuntimeConfigAssignments ??
            getBootstrapChannelSecrets(channelId)?.collectRuntimeConfigAssignments;
        // Bootstrap contracts cover built-in channels before plugin contract loading is available.
        collectRuntimeConfigAssignments?.(params);
    }
}
