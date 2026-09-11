import { finalizeNpmSpecArchiveInstall, installFromNpmSpecArchiveWithInstaller, } from "./npm-pack-install.js";
import { validateRegistryNpmSpec } from "./npm-registry-spec.js";
/**
 * Validates a registry npm spec, downloads its archive, and delegates final installation.
 * The caller supplies archive-specific params without `archivePath`; this helper injects
 * the downloaded archive path and normalizes the npm archive flow result.
 */
export async function installFromValidatedNpmSpecArchive(params) {
    const spec = params.spec.trim();
    const specError = validateRegistryNpmSpec(spec);
    if (specError) {
        // Reject unsupported specs before any network or archive extraction work starts.
        return { ok: false, error: specError };
    }
    const flowResult = await installFromNpmSpecArchiveWithInstaller({
        tempDirPrefix: params.tempDirPrefix,
        spec,
        timeoutMs: params.timeoutMs,
        expectedIntegrity: params.expectedIntegrity,
        onIntegrityDrift: params.onIntegrityDrift,
        warn: params.warn,
        installFromArchive: params.installFromArchive,
        archiveInstallParams: params.archiveInstallParams,
    });
    return finalizeNpmSpecArchiveInstall(flowResult);
}
