import { primeConfiguredBindingRegistry } from "../channels/plugins/configured-binding-registry.js";
import { applyPluginAutoEnable } from "../config/plugin-auto-enable.js";
import { findActiveDegradedPlugin, formatPluginVerificationDiagnostic, } from "../plugins/runtime-degraded-state.js";
import { resolveDurableWorkerProviderAutoEnabledReasons } from "../plugins/worker-provider-manifest.js";
import { mergeActivationSectionsIntoRuntimeConfig } from "./plugin-activation-runtime-config.js";
import { loadGatewayPlugins } from "./server-plugins.js";
// Diagnostics are logged after registry priming so startup output contains
// plugin ids/source hints without exposing internal diagnostic objects.
function logGatewayPluginDiagnostics(params) {
    for (const diag of params.diagnostics) {
        const degradedPlugin = diag.pluginId ? findActiveDegradedPlugin(diag.pluginId) : undefined;
        // Startup preflight already emitted this typed owner diagnostic. Keep it
        // in the registry for health/status, but do not print it a second time.
        if (diag.code === "plugin-verification" &&
            degradedPlugin &&
            diag.message === formatPluginVerificationDiagnostic(degradedPlugin.diagnostic)) {
            continue;
        }
        const details = [
            diag.pluginId ? `plugin=${diag.pluginId}` : null,
            diag.source ? `source=${diag.source}` : null,
        ]
            .filter((entry) => Boolean(entry))
            .join(", ");
        const message = details
            ? `[plugins] ${diag.message} (${details})`
            : `[plugins] ${diag.message}`;
        if (diag.level === "error") {
            params.log.error(message);
        }
        else {
            params.log.info(message);
        }
    }
}
/** Prepares gateway plugin runtime and returns the loaded plugin registry state. */
export function prepareGatewayPluginLoad(params) {
    const activationSourceConfig = params.activationSourceConfig ?? params.cfg;
    const autoEnabled = applyPluginAutoEnable({
        config: activationSourceConfig,
        env: process.env,
        ...(params.pluginLookUpTable?.manifestRegistry
            ? { manifestRegistry: params.pluginLookUpTable.manifestRegistry }
            : {}),
        discovery: params.pluginLookUpTable?.discovery,
        ambientEnvTriggers: params.ambientEnvTriggers,
    });
    const resolvedConfig = activationSourceConfig === params.cfg
        ? autoEnabled.config
        : mergeActivationSectionsIntoRuntimeConfig({
            runtimeConfig: params.cfg,
            activationConfig: autoEnabled.config,
        });
    const durableReasons = params.pluginLookUpTable
        ? resolveDurableWorkerProviderAutoEnabledReasons(params.pluginLookUpTable.manifestRegistry, params.pluginLookUpTable.workerProviderIds)
        : {};
    const autoEnabledReasons = { ...autoEnabled.autoEnabledReasons, ...durableReasons };
    const loaded = loadGatewayPlugins({
        cfg: resolvedConfig,
        activationSourceConfig,
        autoEnabledReasons,
        workspaceDir: params.workspaceDir,
        log: params.log,
        ...(params.coreGatewayHandlers !== undefined && {
            coreGatewayHandlers: params.coreGatewayHandlers,
        }),
        ...(params.coreGatewayMethodNames !== undefined && {
            coreGatewayMethodNames: params.coreGatewayMethodNames,
        }),
        ...(params.hostServices !== undefined && {
            hostServices: params.hostServices,
        }),
        baseMethods: params.baseMethods,
        pluginIds: params.pluginIds,
        pluginLookUpTable: params.pluginLookUpTable,
        pluginMetadataSnapshot: params.pluginMetadataSnapshot,
        channelPluginLoadIntent: params.channelPluginLoadIntent ?? "full",
        suppressPluginInfoLogs: params.suppressPluginInfoLogs,
        startupTrace: params.startupTrace,
        ambientEnvTriggers: params.ambientEnvTriggers,
        ...(params.resolveGatewayContext
            ? { resolveGatewayContext: params.resolveGatewayContext }
            : {}),
    });
    primeConfiguredBindingRegistry({ cfg: resolvedConfig });
    if ((params.logDiagnostics ?? true) && loaded.pluginRegistry.diagnostics.length > 0) {
        logGatewayPluginDiagnostics({
            diagnostics: loaded.pluginRegistry.diagnostics,
            log: params.log,
        });
    }
    return loaded;
}
/** Loads gateway plugins during normal gateway startup. */
export function loadGatewayStartupPlugins(params) {
    return prepareGatewayPluginLoad(params);
}
