import { resolveExecPolicyForMode } from "./exec-approvals.js";
export function applyExecPolicyLayer(base, layer) {
    if (!layer) {
        return base;
    }
    if (layer.mode) {
        return {
            ...base,
            mode: layer.mode,
            ...resolveExecPolicyForMode(layer.mode),
        };
    }
    if (layer.security !== undefined || layer.ask !== undefined) {
        const { mode: _mode, ...baseWithoutMode } = base;
        return {
            ...baseWithoutMode,
            security: layer.security ?? base.security,
            ask: layer.ask ?? base.ask,
        };
    }
    return base;
}
