import { createModelCatalogRegistrationHandlers } from "./model-catalog-registration.js";
import { createEmptyPluginRegistry } from "./registry-empty.js";
import { bindPluginRegistryRuntime } from "./registry-runtime-binding.js";
/** Decode the public mode once so domain registrars do not repeat string checks. */
export function resolvePluginRegistrationCapabilities(mode) {
    const capabilityHandlers = mode === "full" || mode === "discovery" || mode === "tool-discovery";
    return {
        capabilityHandlers,
        setupRuntimeHandlers: mode === "setup-runtime",
        runtimeChannel: mode !== "setup-only" && mode !== "tool-discovery",
    };
}
function normalizeHookTimeoutMs(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return undefined;
    }
    return Math.floor(value);
}
export function resolveTypedHookTimeoutMs(params) {
    return (normalizeHookTimeoutMs(params.policy?.timeouts?.[params.hookName]) ??
        normalizeHookTimeoutMs(params.policy?.timeoutMs) ??
        normalizeHookTimeoutMs(params.opts?.timeoutMs));
}
export function createPluginRegistryState(registryParams) {
    const registry = createEmptyPluginRegistry();
    bindPluginRegistryRuntime(registry, registryParams.runtime);
    const coreGatewayMethodNames = Array.from(new Set([
        ...(registryParams.coreGatewayMethodNames ?? []),
        ...Object.keys(registryParams.coreGatewayHandlers ?? {}),
    ])).toSorted();
    registry.coreGatewayMethodNames = coreGatewayMethodNames;
    const pushDiagnostic = (diagnostic) => {
        registry.diagnostics.push(diagnostic);
    };
    const reportRegistrationError = (record, message) => {
        pushDiagnostic({ level: "error", pluginId: record.id, source: record.source, message });
    };
    const reportRegistrationWarning = (record, message) => {
        pushDiagnostic({ level: "warn", pluginId: record.id, source: record.source, message });
    };
    const modelCatalogRegistrars = createModelCatalogRegistrationHandlers({
        registry,
        pushDiagnostic,
    });
    return {
        registry,
        registryParams,
        allowProcessHomeSessionCatalogs: registryParams.allowProcessHomeSessionCatalogs ?? true,
        coreGatewayMethods: new Set(coreGatewayMethodNames),
        getHostCronService: () => registryParams.hostServices?.cron,
        pluginsWithChannelRegistrationConflict: new Set(),
        pluginSideEffectGuards: new Map(),
        pushDiagnostic,
        reportRegistrationError,
        reportRegistrationWarning,
        ...modelCatalogRegistrars,
    };
}
