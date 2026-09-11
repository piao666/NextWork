import { requireActivePluginRegistry } from "./runtime.js";
export function getCompactionProvider(id) {
    return requireActivePluginRegistry().compactionProviders.find((entry) => entry.provider.id === id)
        ?.provider;
}
