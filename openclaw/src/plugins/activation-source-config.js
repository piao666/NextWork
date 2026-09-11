/** Resolves the source config snapshot used for plugin activation policy decisions. */
import { getRuntimeConfigSnapshot, getRuntimeConfigSourceSnapshot, } from "../config/runtime-snapshot.js";
/** Resolves the source config used for plugin activation policy decisions. */
export function resolvePluginActivationSourceConfig(params) {
    if (params.activationSourceConfig !== undefined) {
        return params.activationSourceConfig;
    }
    const sourceSnapshot = getRuntimeConfigSourceSnapshot();
    if (sourceSnapshot && params.config === getRuntimeConfigSnapshot()) {
        return sourceSnapshot;
    }
    return params.config ?? {};
}
