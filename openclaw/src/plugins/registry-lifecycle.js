/** Tracks active and retired plugin registries so stale runtime calls can be rejected. */
import { PluginLoaderCacheState } from "./loader-cache-state.js";
const MAX_PLUGIN_REGISTRY_CACHE_ENTRIES = 128;
export const pluginLoaderCacheState = new PluginLoaderCacheState(MAX_PLUGIN_REGISTRY_CACHE_ENTRIES);
const retiredRegistries = new WeakSet();
const activatedRegistries = new WeakSet();
const registryEpochs = new WeakMap();
const recordEpochs = new WeakMap();
const revokedRecordEpoch = Object.freeze({});
/** Marks a registry retired so late runtime calls can reject stale plugin state. */
export function markPluginRegistryRetired(registry) {
    if (registry) {
        retiredRegistries.add(registry);
        registryEpochs.delete(registry);
        // Retired registrations cannot be reused and retain their Gateway/cache generation.
        // Release every cache key now, including keys that will never be looked up again.
        pluginLoaderCacheState.deleteValue(registry);
    }
}
/** Marks a registry active and clears any previous retired state. */
export function markPluginRegistryActive(registry) {
    if (registry) {
        activatedRegistries.add(registry);
        retiredRegistries.delete(registry);
        // Every activation owns a fresh opaque generation. A retired closure cannot
        // regain authority merely because the same registry object becomes active.
        registryEpochs.set(registry, Object.freeze({}));
    }
}
/** Capture the exact activation generation currently owned by a registry. */
export function capturePluginRegistryLifecycleEpoch(registry) {
    return retiredRegistries.has(registry) ? undefined : registryEpochs.get(registry);
}
/** True only while the exact captured registry activation remains current. */
export function isPluginRegistryLifecycleEpochActive(registry, epoch) {
    return !retiredRegistries.has(registry) && registryEpochs.get(registry) === epoch;
}
/** Mint the exact record generation used by one registered native channel runtime. */
export function activatePluginRecordLifecycleEpoch(registry, record) {
    const registryEpoch = registryEpochs.get(registry);
    if (!registryEpoch || retiredRegistries.has(registry)) {
        return undefined;
    }
    const epoch = Object.freeze({ registryEpoch });
    const epochs = recordEpochs.get(registry) ?? new WeakMap();
    epochs.set(record, epoch);
    recordEpochs.set(registry, epochs);
    return epoch;
}
/** Return an epoch only while its exact registry activation and record remain current. */
export function isPluginRecordLifecycleEpochActive(registry, record, epoch) {
    const registryEpoch = registryEpochs.get(registry);
    const epochRegistry = Object.getOwnPropertyDescriptor(epoch, "registryEpoch");
    return (registryEpoch !== undefined &&
        !retiredRegistries.has(registry) &&
        epochRegistry !== undefined &&
        "value" in epochRegistry &&
        epochRegistry.value === registryEpoch &&
        recordEpochs.get(registry)?.get(record) === epoch);
}
/** Revoke one record without changing unrelated records in the same registry. */
export function revokePluginRecordLifecycleEpoch(registry, record) {
    const epochs = recordEpochs.get(registry) ?? new WeakMap();
    epochs.set(record, revokedRecordEpoch);
    recordEpochs.set(registry, epochs);
}
/** True when a registry has been activated for runtime use. */
export function isPluginRegistryActivated(registry) {
    return activatedRegistries.has(registry);
}
/** True when a registry has been retired by a newer active registry. */
export function isPluginRegistryRetired(registry) {
    return retiredRegistries.has(registry);
}
/** Capture an activation; reactivating the same objects must not revive an old operation. */
export function capturePluginLifecycleAuthority(registry, record, options) {
    const epoch = registryEpochs.get(registry);
    const recordEpoch = record && recordEpochs.get(registry)?.get(record);
    if ((!epoch && !options?.scopedRuntime) ||
        retiredRegistries.has(registry) ||
        recordEpoch === revokedRecordEpoch) {
        return undefined;
    }
    return () => registryEpochs.get(registry) === epoch &&
        !retiredRegistries.has(registry) &&
        (!record ||
            (registry.plugins.includes(record) &&
                record.enabled &&
                record.status === "loaded" &&
                recordEpochs.get(registry)?.get(record) === recordEpoch));
}
