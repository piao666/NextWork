// Runtime bridge for plugin-provided text transforms.
import { mergePluginTextTransforms } from "../agents/plugin-text-transforms.js";
import { getActiveRuntimePluginRegistry } from "./active-runtime-registry.js";
/** Resolves merged text transforms from the active runtime plugin registry. */
export function resolveRuntimeTextTransforms() {
    const registry = getActiveRuntimePluginRegistry();
    const pluginTextTransforms = Array.isArray(registry?.textTransforms)
        ? registry.textTransforms.map((entry) => entry.transforms)
        : [];
    return mergePluginTextTransforms(...pluginTextTransforms);
}
