import { resolveStateDir } from "../../config/paths.js";
function unavailable(method) {
    return () => {
        throw new Error(`${method} is only available through the plugin runtime proxy.`);
    };
}
/** The registry proxy grants storage; the base runtime never grants it directly. */
export function createRuntimeState() {
    return {
        resolveStateDir,
        openBlobStore: unavailable("openBlobStore"),
        openKeyedStore: unavailable("openKeyedStore"),
        openSyncKeyedStore: unavailable("openSyncKeyedStore"),
        openChannelIngressQueue: unavailable("openChannelIngressQueue"),
        openChannelIngressDrain: unavailable("openChannelIngressDrain"),
    };
}
