import { buildNpmResolutionInstallFields, resolveNpmInstallRecordSpec } from "./installs.js";
import { formatNewerExactPinnedNpmDefaultLineMessage } from "./update-attempt.js";
import { resolveNewerExactPinnedNpmDefaultLine, } from "./update-source.js";
export async function reconcileUnchangedUpdate(params) {
    const newerExactPinnedDefaultLine = !params.hasSpecOverride && !params.hasOfficialNpmSpec
        ? await resolveNewerExactPinnedNpmDefaultLine({
            currentVersion: params.currentVersion,
            effectiveSpec: params.effectiveSpec,
            probeNpmVersion: params.resolution.version,
            updateChannel: params.updateChannel,
            timeoutMs: params.timeoutMs,
        })
        : undefined;
    let config = params.config;
    let changed = false;
    if (params.syncOfficialInstall) {
        const nextRecordSpec = resolveNpmInstallRecordSpec({
            requestedSpec: params.recordSpec,
            resolution: params.resolution,
            pinResolvedRegistrySpec: !params.preserveRecordIntent,
        });
        if (nextRecordSpec !== params.record.spec) {
            const resolutionFields = buildNpmResolutionInstallFields(params.resolution);
            config = {
                ...config,
                plugins: {
                    ...config.plugins,
                    installs: {
                        ...config.plugins?.installs,
                        [params.pluginId]: {
                            ...params.record,
                            spec: nextRecordSpec,
                            resolvedName: resolutionFields.resolvedName ?? params.record.resolvedName,
                            resolvedVersion: resolutionFields.resolvedVersion ?? params.record.resolvedVersion,
                            resolvedSpec: resolutionFields.resolvedSpec ?? params.record.resolvedSpec,
                            integrity: resolutionFields.integrity ?? params.record.integrity,
                            shasum: resolutionFields.shasum ?? params.record.shasum,
                            resolvedAt: resolutionFields.resolvedAt ?? params.record.resolvedAt,
                        },
                    },
                },
            };
            changed = true;
        }
    }
    return {
        config,
        changed,
        outcome: {
            pluginId: params.pluginId,
            status: "unchanged",
            currentVersion: params.currentVersion,
            nextVersion: newerExactPinnedDefaultLine?.version ?? params.resolution.version,
            message: newerExactPinnedDefaultLine && params.effectiveSpec
                ? formatNewerExactPinnedNpmDefaultLineMessage({
                    pluginId: params.pluginId,
                    effectiveSpec: params.effectiveSpec,
                    currentVersion: params.currentVersion,
                    newer: newerExactPinnedDefaultLine,
                })
                : `${params.pluginId} is up to date (${params.currentVersion}).`,
        },
    };
}
