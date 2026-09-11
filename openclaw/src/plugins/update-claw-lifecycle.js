import { parseClawHubPluginSpec } from "../infra/clawhub-spec.js";
import { markClawPackageIndependentlyOwned } from "../state/claw-package-adoption.js";
import { withClawPackageLifecycleLease } from "../state/claw-package-lifecycle-lease.js";
import { installPluginFromNpmSpec } from "./install.js";
export function resolveRecordedClawHubPackage(record) {
    if (record.source !== "clawhub") {
        return undefined;
    }
    return (record.clawhubPackage ??
        parseClawHubPluginSpec(record.spec ?? "")?.name ??
        parseClawHubPluginSpec(record.resolvedSpec ?? "")?.name);
}
export function createTrackedNpmUpdateInstaller(onRun) {
    return async (params) => {
        onRun();
        return await installPluginFromNpmSpec(params);
    };
}
export async function runPluginUpdateWithClawHubLease(params) {
    try {
        if (!params.clawhubPackage || params.dryRun) {
            return await params.run();
        }
        return await withClawPackageLifecycleLease({ kind: "plugin", source: "clawhub", ref: params.clawhubPackage }, async () => {
            markClawPackageIndependentlyOwned({
                kind: "plugin",
                source: "clawhub",
                ref: params.clawhubPackage,
            });
            return await params.run();
        }, { required: true });
    }
    catch (error) {
        return {
            kind: "exception",
            message: `Failed to update ${params.pluginId}: ${error instanceof Error ? error.message : String(error)}`,
            error,
        };
    }
}
