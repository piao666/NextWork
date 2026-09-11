/**
 * Resolves CLI runtime backends registered by plugins or setup metadata.
 */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { resolveRuntimeCliBackends } from "../plugins/cli-backends.runtime.js";
import { resolvePluginSetupCliBackend, resolvePluginSetupRegistry, } from "../plugins/setup-registry.js";
import { resolveRuntimeTextTransforms } from "../plugins/text-transforms.runtime.js";
import { mergePluginTextTransforms } from "./plugin-text-transforms.js";
const defaultCliBackendsDeps = {
    resolvePluginSetupCliBackend,
    resolvePluginSetupRegistry,
    resolveRuntimeCliBackends,
};
let cliBackendsDeps = defaultCliBackendsDeps;
function normalizeBundleMcpMode(mode, enabled) {
    if (!enabled) {
        return undefined;
    }
    return mode ?? "claude-config-file";
}
function normalizeBackendKey(key) {
    return normalizeProviderId(key);
}
function resolveRegisteredBackend(provider) {
    const normalized = normalizeBackendKey(provider);
    return cliBackendsDeps
        .resolveRuntimeCliBackends()
        .find((entry) => normalizeBackendKey(entry.id) === normalized);
}
function resolveCliBackendModelProvider(backend) {
    const provider = backend.modelProvider?.trim();
    return provider ? normalizeProviderId(provider) : undefined;
}
function addCliRuntimeModelBinding(bindings, params) {
    const provider = resolveCliBackendModelProvider(params.backend);
    const runtime = normalizeBackendKey(params.backend.id);
    if (!provider || !runtime) {
        return;
    }
    bindings.set(`${provider}:${runtime}`, {
        provider,
        runtime,
        ...(params.pluginId ? { pluginId: params.pluginId } : {}),
    });
}
/** Lists model-provider to CLI-runtime bindings from runtime and optional setup registries. */
export function listCliRuntimeModelBackendBindings(params = {}) {
    const bindings = new Map();
    for (const backend of cliBackendsDeps.resolveRuntimeCliBackends()) {
        addCliRuntimeModelBinding(bindings, {
            backend,
            ...(backend.pluginId ? { pluginId: backend.pluginId } : {}),
        });
    }
    if (params.includeSetupRegistry === true) {
        for (const entry of cliBackendsDeps.resolvePluginSetupRegistry({
            config: params.config,
            env: params.env,
        }).cliBackends) {
            addCliRuntimeModelBinding(bindings, {
                backend: entry.backend,
                pluginId: entry.pluginId,
            });
        }
    }
    return [...bindings.values()].toSorted((left, right) => left.provider === right.provider
        ? left.runtime.localeCompare(right.runtime)
        : left.provider.localeCompare(right.provider));
}
/** Lists CLI runtime ids that alias canonical model providers. */
export function listCliRuntimeProviderIds(params = {}) {
    // Only CLI backends with a canonical modelProvider are runtime aliases that
    // should be hidden from model-provider pickers. Standalone CLI backends own
    // direct refs such as acme-cli/model and must remain selectable.
    return [
        ...new Set(listCliRuntimeModelBackendBindings(params)
            .map((binding) => normalizeBackendKey(binding.runtime))
            .filter(Boolean)),
    ].toSorted();
}
/** Resolves the canonical model provider served by a CLI runtime id. */
export function resolveCliRuntimeCanonicalProvider(params) {
    const runtime = normalizeBackendKey(params.runtime ?? "");
    if (!runtime) {
        return undefined;
    }
    const runtimeBinding = listCliRuntimeModelBackendBindings().find((binding) => binding.runtime === runtime);
    if (runtimeBinding) {
        return runtimeBinding.provider;
    }
    if (params.includeSetupRegistry !== true) {
        return undefined;
    }
    const setupBackend = cliBackendsDeps.resolvePluginSetupCliBackend({
        backend: runtime,
        config: params.config,
        env: params.env,
    });
    return setupBackend ? resolveCliBackendModelProvider(setupBackend.backend) : undefined;
}
/** Resolves the binding for one provider/runtime pair when registered. */
export function resolveCliRuntimeModelBackendBinding(params) {
    const provider = normalizeProviderId(params.provider ?? "");
    const runtime = normalizeBackendKey(params.runtime ?? "");
    if (!provider || !runtime) {
        return undefined;
    }
    const runtimeBinding = listCliRuntimeModelBackendBindings().find((binding) => binding.provider === provider && binding.runtime === runtime);
    if (runtimeBinding) {
        return runtimeBinding;
    }
    const includeSetupRegistry = params.config !== undefined || params.env !== undefined;
    if (!includeSetupRegistry) {
        return undefined;
    }
    const setupBackend = cliBackendsDeps.resolvePluginSetupCliBackend({
        backend: runtime,
        config: params.config,
        env: params.env,
    });
    if (!setupBackend) {
        return undefined;
    }
    const setupProvider = resolveCliBackendModelProvider(setupBackend.backend);
    return setupProvider === provider
        ? {
            provider,
            runtime,
            ...(setupBackend.pluginId ? { pluginId: setupBackend.pluginId } : {}),
        }
        : undefined;
}
/** Checks whether a runtime is registered to serve a model provider. */
export function isCliRuntimeModelBackendForProvider(params) {
    return resolveCliRuntimeModelBackendBinding(params) !== undefined;
}
/** Resolves live-test defaults advertised by a CLI backend plugin. */
export function resolveCliBackendLiveTest(provider) {
    const normalized = normalizeBackendKey(provider);
    const entry = cliBackendsDeps.resolvePluginSetupCliBackend({ backend: normalized }) ??
        cliBackendsDeps
            .resolveRuntimeCliBackends()
            .find((backend) => normalizeBackendKey(backend.id) === normalized);
    if (!entry) {
        return null;
    }
    const backend = "backend" in entry ? entry.backend : entry;
    return {
        defaultModelRef: backend.liveTest?.defaultModelRef,
        defaultImageProbe: backend.liveTest?.defaultImageProbe === true,
        defaultMcpProbe: backend.liveTest?.defaultMcpProbe === true,
        dockerNpmPackage: backend.liveTest?.docker?.npmPackage,
        dockerBinaryName: backend.liveTest?.docker?.binaryName,
    };
}
/** Resolves the executable CLI backend registered by its owning plugin. */
export function resolveCliBackendConfig(provider, cfg, options = {}) {
    const normalized = normalizeBackendKey(provider);
    const normalizeContext = {
        backendId: normalized,
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(cfg ? { config: cfg } : {}),
    };
    const runtimeTextTransforms = resolveRuntimeTextTransforms();
    const registered = resolveRegisteredBackend(normalized);
    const backend = registered ?? cliBackendsDeps.resolvePluginSetupCliBackend({ backend: normalized })?.backend;
    if (!backend) {
        return null;
    }
    const baseConfig = registered ? { ...backend.config } : backend.config;
    const config = backend.normalizeConfig
        ? backend.normalizeConfig(baseConfig, normalizeContext)
        : baseConfig;
    const command = config.command?.trim();
    if (!command) {
        return null;
    }
    const modelProvider = resolveCliBackendModelProvider(backend);
    const bundleMcp = backend.bundleMcp === true;
    return {
        id: normalized,
        ...(modelProvider ? { modelProvider } : {}),
        config: { ...config, command },
        bundleMcp,
        bundleMcpMode: normalizeBundleMcpMode(backend.bundleMcpMode, bundleMcp),
        ...(registered ? { pluginId: registered.pluginId } : {}),
        transformSystemPrompt: backend.transformSystemPrompt,
        textTransforms: mergePluginTextTransforms(runtimeTextTransforms, backend.textTransforms),
        defaultAuthProfileId: backend.defaultAuthProfileId,
        authEpochMode: backend.authEpochMode,
        autoSelectAuthProfile: backend.autoSelectAuthProfile,
        contextEngineHostCapabilities: backend.contextEngineHostCapabilities,
        ownsNativeCompaction: backend.ownsNativeCompaction,
        manualCompaction: backend.manualCompaction,
        prepareExecution: backend.prepareExecution,
        resolveExecutionArgs: backend.resolveExecutionArgs,
        resolveModelId: backend.resolveModelId,
        parseJsonlEvent: backend.parseJsonlEvent,
        toolAvailabilityEnforcement: backend.toolAvailabilityEnforcement,
        nativeToolMode: backend.nativeToolMode,
        sideQuestionToolMode: backend.sideQuestionToolMode,
        runtimeArtifact: backend.runtimeArtifact,
    };
}
/** Test-only dependency controls for CLI backend registry resolution. */
const testing = {
    resetDepsForTest() {
        cliBackendsDeps = defaultCliBackendsDeps;
    },
    setDepsForTest(deps) {
        cliBackendsDeps = {
            ...defaultCliBackendsDeps,
            ...deps,
        };
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.cliBackendsTestApi")] = testing;
}
