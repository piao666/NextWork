import { loadBundledPluginPublicArtifactModuleSync } from "../../plugins/public-surface-loader.js";
/**
 * Loads a bundled channel's public doctor contract.
 */
export function loadBundledChannelDoctorContractApi(channelId) {
    try {
        return loadBundledPluginPublicArtifactModuleSync({
            dirName: channelId,
            artifactBasename: "doctor-contract-api.js",
        });
    }
    catch (error) {
        if (error instanceof Error &&
            error.message.startsWith("Unable to resolve bundled plugin public surface ")) {
            return undefined;
        }
        throw error;
    }
}
