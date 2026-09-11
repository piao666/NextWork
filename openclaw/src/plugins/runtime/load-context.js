import { createSubsystemLogger } from "../../logging.js";
const log = createSubsystemLogger("plugins");
// Source and built consumers must read the same facts from the owning registry.
const pluginRuntimeLoadContext = Symbol.for("openclaw.pluginRuntimeLoadContext");
export function setPluginRuntimeLoadContext(registry, context) {
    // SAFETY: Internal registries are extensible; this module owns the optional symbol slot.
    registry[pluginRuntimeLoadContext] = context;
}
/** Reads load facts carried by an exact lifecycle-owned registry. */
export const getPluginRuntimeLoadContext = (registry) => 
// SAFETY: Only the setter above writes this optional registry-owned symbol slot.
registry?.[pluginRuntimeLoadContext];
/** Creates the default plugin runtime loader logger. */
export function createPluginRuntimeLoaderLogger() {
    return {
        info: (message) => log.info(message),
        warn: (message) => log.warn(message),
        error: (message) => log.error(message),
        debug: (message) => log.debug(message),
    };
}
/** Builds plugin load options from a resolved runtime load context. */
export function buildPluginRuntimeLoadOptions(context, overrides) {
    return buildPluginRuntimeLoadOptionsFromValues(context, overrides);
}
/** Builds plugin load options from explicit runtime load values. */
export function buildPluginRuntimeLoadOptionsFromValues(values, overrides) {
    return {
        config: values.config,
        activationSourceConfig: values.activationSourceConfig,
        autoEnabledReasons: values.autoEnabledReasons,
        workspaceDir: values.workspaceDir,
        env: values.env,
        logger: values.logger,
        manifestRegistry: values.manifestRegistry,
        installRecords: values.installRecords,
        preferBuiltPluginArtifacts: values.preferBuiltPluginArtifacts,
        ...overrides,
    };
}
