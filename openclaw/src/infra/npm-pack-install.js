// Installs packages from npm pack artifacts for smoke and release checks.
import { packNpmSpecToArchive, withInstallWorkspace, } from "./install-source-utils.js";
import { resolveNpmIntegrityDriftWithDefaultMessage, } from "./npm-integrity.js";
import { formatPrereleaseResolutionError, isPrereleaseResolutionAllowed, parseRegistryNpmSpec, } from "./npm-registry-spec.js";
/**
 * Adapts installers with additional domain params to the shared npm-pack flow.
 * The archive path stays owned by this module so callers cannot install a stale
 * or caller-supplied tarball while reusing the npm resolution checks.
 */
export async function installFromNpmSpecArchiveWithInstaller(params) {
    return await installFromNpmSpecArchive({
        tempDirPrefix: params.tempDirPrefix,
        spec: params.spec,
        timeoutMs: params.timeoutMs,
        expectedIntegrity: params.expectedIntegrity,
        onIntegrityDrift: params.onIntegrityDrift,
        warn: params.warn,
        installFromArchive: async ({ archivePath }) => await params.installFromArchive({
            archivePath,
            ...params.archiveInstallParams,
        }),
    });
}
function isSuccessfulInstallResult(result) {
    return result.ok;
}
/**
 * Collapses the shared flow result back into the installer's result union while
 * preserving npm metadata only for a successful install.
 */
export function finalizeNpmSpecArchiveInstall(flowResult) {
    if (!flowResult.ok) {
        return flowResult;
    }
    const installResult = flowResult.installResult;
    if (!isSuccessfulInstallResult(installResult)) {
        return installResult;
    }
    const finalized = {
        ...installResult,
        npmResolution: flowResult.npmResolution,
        ...(flowResult.integrityDrift ? { integrityDrift: flowResult.integrityDrift } : {}),
    };
    return finalized;
}
/**
 * Packs a validated registry npm spec into a temporary tarball, verifies the
 * resolved package metadata, then delegates archive extraction to the caller.
 */
async function installFromNpmSpecArchive(params) {
    return await withInstallWorkspace(params.tempDirPrefix, async (tmpDir) => {
        const parsedSpec = parseRegistryNpmSpec(params.spec);
        if (!parsedSpec) {
            return {
                ok: false,
                error: "unsupported npm spec",
            };
        }
        // Pack before checking prerelease policy so dist-tag and range specs are
        // evaluated against the version the registry actually resolved.
        const packedResult = await packNpmSpecToArchive({
            spec: params.spec,
            timeoutMs: params.timeoutMs,
            cwd: tmpDir,
        });
        if (!packedResult.ok) {
            return packedResult;
        }
        const npmResolution = {
            ...packedResult.metadata,
            resolvedAt: new Date().toISOString(),
        };
        if (npmResolution.version &&
            !isPrereleaseResolutionAllowed({
                spec: parsedSpec,
                resolvedVersion: npmResolution.version,
            })) {
            return {
                ok: false,
                error: formatPrereleaseResolutionError({
                    spec: parsedSpec,
                    resolvedVersion: npmResolution.version,
                }),
            };
        }
        // Integrity drift is the last shared gate before extraction; installer
        // callbacks should only run for archives the caller accepted.
        const driftResult = await resolveNpmIntegrityDriftWithDefaultMessage({
            spec: params.spec,
            expectedIntegrity: params.expectedIntegrity,
            resolution: npmResolution,
            onIntegrityDrift: params.onIntegrityDrift,
            warn: params.warn,
        });
        if (driftResult.error) {
            return {
                ok: false,
                error: driftResult.error,
            };
        }
        const installResult = await params.installFromArchive({
            archivePath: packedResult.archivePath,
        });
        return {
            ok: true,
            installResult,
            npmResolution,
            integrityDrift: driftResult.integrityDrift,
        };
    });
}
