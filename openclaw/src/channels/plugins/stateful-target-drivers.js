import { resolveGlobalMap } from "../../shared/global-singleton.js";
const registeredStatefulBindingTargetDrivers = resolveGlobalMap(Symbol.for("openclaw.statefulBindingTargetDrivers"), "plugin-registry");
function listStatefulBindingTargetDrivers() {
    return [...registeredStatefulBindingTargetDrivers.values()];
}
export function registerStatefulBindingTargetDriver(driver) {
    const id = driver.id.trim();
    if (!id) {
        throw new Error("Stateful binding target driver id is required");
    }
    const normalized = { ...driver, id };
    const existing = registeredStatefulBindingTargetDrivers.get(id);
    if (existing) {
        // Builtins and tests may register through multiple load paths. First writer
        // wins so process-local sessions keep using the same driver instance.
        return () => { };
    }
    registeredStatefulBindingTargetDrivers.set(id, normalized);
    return () => {
        // Cleanup owns only this registration; a later replacement must survive stale disposal.
        if (registeredStatefulBindingTargetDrivers.get(id) === normalized) {
            registeredStatefulBindingTargetDrivers.delete(id);
        }
    };
}
export function getStatefulBindingTargetDriver(id) {
    const normalizedId = id.trim();
    if (!normalizedId) {
        return null;
    }
    return registeredStatefulBindingTargetDrivers.get(normalizedId) ?? null;
}
export function resolveStatefulBindingTargetBySessionKey(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        return null;
    }
    // Session keys are globally opaque to callers. Ask each registered driver so
    // channel-specific encodings stay private to their owner.
    for (const driver of listStatefulBindingTargetDrivers()) {
        const bindingTarget = driver.resolveTargetBySessionKey?.({
            cfg: params.cfg,
            sessionKey,
        });
        if (bindingTarget) {
            return {
                driver,
                bindingTarget,
            };
        }
    }
    return null;
}
