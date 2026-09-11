// Runtime dependency adapters for status scans.
// Keeps plugin/runtime modules outside the core scan files until a caller needs them.
import { getTailnetHostname } from "../infra/tailscale.js";
import { getActiveMemorySearchManagerCore } from "../plugins/memory-runtime.js";
export { getTailnetHostname };
/** Returns a narrow memory manager adapter for status probing. */
export async function getMemorySearchManager(params) {
    const { manager } = await getActiveMemorySearchManagerCore(params);
    if (!manager) {
        return { manager: null };
    }
    const probeVectorStoreAvailability = manager.probeVectorStoreAvailability
        ? async () => await manager.probeVectorStoreAvailability()
        : undefined;
    return {
        manager: {
            probeVectorStoreAvailability,
            // Expose only the status-facing methods so shared scan code stays decoupled from plugin internals.
            async probeVectorAvailability() {
                return await manager.probeVectorAvailability();
            },
            status() {
                return manager.status();
            },
            close: manager.close ? async () => await manager.close?.() : undefined,
        },
    };
}
