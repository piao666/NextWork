const PLUGIN_REGISTRY_RUNTIME = Symbol.for("openclaw.pluginRegistryRuntime");
export function bindPluginRegistryRuntime(registry, runtime) {
    Object.defineProperty(registry, PLUGIN_REGISTRY_RUNTIME, {
        configurable: false,
        enumerable: false,
        value: runtime,
        writable: false,
    });
}
export function getPluginRegistryRuntime(registry) {
    return registry[PLUGIN_REGISTRY_RUNTIME];
}
