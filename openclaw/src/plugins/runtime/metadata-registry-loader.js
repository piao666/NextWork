import { loadPluginRegistryHandle } from "../loader.js";
import { hasExplicitPluginIdScope } from "../plugin-scope.js";
import { buildPluginRuntimeLoadOptions } from "./load-context.js";
import { resolvePluginRuntimeLoadContext } from "./load-context.resolve.js";
/** Loads a non-activated plugin metadata registry snapshot for validation/status callers. */
export function loadPluginMetadataRegistrySnapshot(options) {
    const context = options?.runtimeContext ?? resolvePluginRuntimeLoadContext(options);
    return loadPluginRegistryHandle(buildPluginRuntimeLoadOptions(context, {
        ...(options?.config !== undefined ? { config: options.config } : {}),
        ...(options?.activationSourceConfig !== undefined
            ? { activationSourceConfig: options.activationSourceConfig }
            : {}),
        ...(options?.workspaceDir !== undefined ? { workspaceDir: options.workspaceDir } : {}),
        ...(options?.env !== undefined ? { env: options.env } : {}),
        ...(options?.logger !== undefined ? { logger: options.logger } : {}),
        throwOnLoadError: true,
        cache: false,
        mode: "validate",
        loadModules: options?.loadModules,
        ...(hasExplicitPluginIdScope(options?.onlyPluginIds)
            ? { onlyPluginIds: options?.onlyPluginIds }
            : {}),
        ...(options?.manifestRegistry ? { manifestRegistry: options.manifestRegistry } : {}),
    }));
}
