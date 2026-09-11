import { hasBundledChannelPackageState, listBundledChannelIdsForPackageState, } from "./package-state-probes.js";
/**
 * Lists bundled channels that declare persisted-auth state metadata.
 */
export function listBundledChannelIdsWithPersistedAuthState(discovery) {
    return listBundledChannelIdsForPackageState("persistedAuthState", discovery);
}
/**
 * Returns whether a bundled channel reports persisted auth state.
 */
export function hasBundledChannelPersistedAuthState(params) {
    return hasBundledChannelPackageState({
        metadataKey: "persistedAuthState",
        channelId: params.channelId,
        cfg: params.cfg,
        env: params.env,
        discovery: params.discovery,
    });
}
