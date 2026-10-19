/** Stable public facade for plugin loading and runtime-registry resolution. */
import { loadOpenClawPlugins, loadOpenClawPluginsDeferred } from "./loader-runtime-load.js";
import type { PluginLoadOptions } from "./loader-types.js";
export {
  clearPluginRegistryLoadCache,
  isPluginRegistryLoadInFlight,
  resolvePluginRegistryLoadCacheKey,
} from "./loader-cache.js";
export { loadOpenClawPluginCliRegistry } from "./loader-cli-registry.js";
export {
  getRuntimePluginRegistryForLoadOptions,
  resolveCompatibleRuntimePluginRegistry,
  resolveRuntimePluginRegistry,
} from "./loader-runtime-registry.js";

/** Loads a caller-owned registry value without changing the process-wide active registry. */
export function loadPluginRegistryHandle(options: PluginLoadOptions = {}) {
  return loadOpenClawPlugins({ ...options, activate: false });
}

/** Loads and installs the registry owned by a process composition root. */
export function loadAndActivateRootPluginRegistry(options: PluginLoadOptions = {}) {
  return loadOpenClawPlugins({ ...options, activate: true });
}

/**
 * Deferred variant of {@link loadAndActivateRootPluginRegistry}: yields the event
 * loop between plugin candidates so a single heavy module load never stalls the
 * gateway event loop. Designed for startup paths where readiness must not wait for
 * every plugin module to transform and evaluate.
 */
export function loadAndActivateRootPluginRegistryDeferred(
  options: PluginLoadOptions = {},
  batchSize = 1,
) {
  return loadOpenClawPluginsDeferred({ ...options, activate: true }, batchSize);
}

export { loadOpenClawPlugins };
export type { PluginLoadOptions };
