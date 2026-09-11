import { createChannelRegistryLoader } from "../registry-loader.js";
const loadOutboundAdapterFromRegistry = createChannelRegistryLoader((entry) => entry.plugin.outbound);
export async function loadChannelOutboundAdapter(id) {
    return loadOutboundAdapterFromRegistry(id);
}
