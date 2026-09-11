import { isBundleCapabilitySupported } from "./bundle-capability-support.js";
export const PLUGIN_ARTIFACT_ADAPTER_IDENTITY = "openclaw/v1";
export function inspectNativePluginArtifact() {
    return { format: "openclaw", mapped: ["plugin"], unavailable: [] };
}
export function inspectBundlePluginArtifact(params) {
    const capabilities = [...new Set(params.capabilities)].toSorted();
    return {
        format: params.format,
        mapped: capabilities.filter((capability) => isBundleCapabilitySupported(params.format, capability)),
        unavailable: capabilities.filter((capability) => !isBundleCapabilitySupported(params.format, capability)),
    };
}
