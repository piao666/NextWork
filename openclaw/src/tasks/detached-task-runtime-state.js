import { assertDirectPluginRegistrationReplacement, requireActivePluginRegistry, resolveDirectPluginRegistrationOwner, } from "../plugins/runtime.js";
const getRegistrations = () => requireActivePluginRegistry().detachedTaskRuntimes;
/** Registers the active detached task lifecycle runtime implementation. */
export function registerDetachedTaskLifecycleRuntime(requestedPluginId, runtime) {
    const registrations = getRegistrations();
    const pluginId = resolveDirectPluginRegistrationOwner(requestedPluginId) ?? requestedPluginId;
    if (registrations[0]) {
        assertDirectPluginRegistrationReplacement(registrations[0].pluginId, "detached task runtime");
    }
    registrations.splice(0, registrations.length, { pluginId, runtime });
}
export function getDetachedTaskLifecycleRuntimeRegistration() {
    const registration = getRegistrations()[0];
    if (!registration) {
        return undefined;
    }
    return {
        pluginId: registration.pluginId,
        runtime: registration.runtime,
    };
}
export function getRegisteredDetachedTaskLifecycleRuntime() {
    return getRegistrations()[0]?.runtime;
}
export function clearDetachedTaskLifecycleRuntimeRegistration() {
    getRegistrations().length = 0;
}
