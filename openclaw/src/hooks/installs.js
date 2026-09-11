import { expectDefined } from "@openclaw/normalization-core";
import { readConfigMachineState, updateConfigMachineState } from "../state/config-machine-state.js";
/** Read canonical hook install records from machine state. */
export function readHookInstalls(options = {}) {
    return (readConfigMachineState("hooks.internal.installs", options) ??
        {});
}
/** Persist one hook install record in machine state. */
export function recordHookInstall(cfg, update, options = {}) {
    const { hookId, ...record } = update;
    updateConfigMachineState("hooks.internal.installs", (current) => {
        const installs = {
            ...current,
            [hookId]: {
                ...current?.[hookId],
                ...record,
                installedAt: record.installedAt ?? new Date().toISOString(),
            },
        };
        installs[hookId] = expectDefined(installs[hookId], "installs entry at hook id");
        return installs;
    }, options);
    return cfg;
}
