// Gateway plugin runtime adapter.
// Loads plugin registries and builds fallback request context for non-WS paths.
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { allowsProcessHomeSessionScan } from "../config/paths.js";
import { applyPluginAutoEnable } from "../config/plugin-auto-enable.js";
import { normalizePluginsConfig } from "../plugins/config-state.js";
import { getCurrentPluginMetadataSnapshot } from "../plugins/current-plugin-metadata-snapshot.js";
import { extractPluginInstallRecordsFromInstalledPluginIndex } from "../plugins/installed-plugin-index-install-records.js";
import { activatePluginRegistry } from "../plugins/loader-shared.js";
import { loadAndActivateRootPluginRegistry } from "../plugins/loader.js";
import { loadPluginLookUpTable } from "../plugins/plugin-lookup-table.js";
import { getPluginModuleLoaderStats } from "../plugins/plugin-module-loader-cache.js";
import { createEmptyPluginRegistry } from "../plugins/registry-empty.js";
import { getActivePluginRegistry } from "../plugins/runtime.js";
import { bindGatewayContextResolver, getPluginRuntimeGatewayRequestScope, withPluginRuntimeGatewayContextResolver, } from "../plugins/runtime/gateway-request-scope.js";
import { buildPluginRuntimeLoadOptions, createPluginRuntimeLoaderLogger, setPluginRuntimeLoadContext, } from "../plugins/runtime/load-context.js";
import { resolvePluginSubagentCompletionRequester } from "../plugins/runtime/subagent-requester-context.js";
import { ADMIN_SCOPE, authorizeOperatorScopesForRequiredScope } from "./method-scopes.js";
import { normalizeOperatorScopeList } from "./operator-scopes.js";
import { dispatchGatewayMethodInProcess, dispatchGatewayMethodInProcessRaw, getInProcessGatewayRequestContext, } from "./server-plugin-in-process-dispatch.js";
import { resolvePluginSubagentToolsAlsoAllow } from "./server-plugin-runtime-client.js";
import { normalizePluginSubagentAllowedModelRef, normalizePluginSubagentRunRuntime, resolvePluginSubagentRequestedModelRef, } from "./server-plugin-subagent-runtime.js";
import { createGatewayHooksRuntime, hasInProcessGatewayContext, openGatewayNodeDuplex, projectGatewayRuntimeNodes, } from "./server-plugins-node-runtime.js";
export { dispatchGatewayMethodInProcess, dispatchGatewayMethodInProcessRaw, getInProcessGatewayRequestContext, };
export { hasInProcessGatewayContext } from "./server-plugins-node-runtime.js";
function resolvePluginSubagentOverridePolicies(cfg) {
    const normalized = normalizePluginsConfig(cfg.plugins);
    const policies = {};
    for (const [pluginId, entry] of Object.entries(normalized.entries)) {
        const allowModelOverride = entry.subagent?.allowModelOverride === true;
        const hasConfiguredAllowlist = entry.subagent?.hasAllowedModelsConfig === true;
        const configuredAllowedModels = entry.subagent?.allowedModels ?? [];
        const allowedModels = new Set();
        let allowAnyModel = false;
        for (const modelRef of configuredAllowedModels) {
            const normalizedModelRef = normalizePluginSubagentAllowedModelRef(modelRef);
            if (!normalizedModelRef) {
                continue;
            }
            if (normalizedModelRef === "*") {
                allowAnyModel = true;
                continue;
            }
            allowedModels.add(normalizedModelRef);
        }
        if (!allowModelOverride &&
            !hasConfiguredAllowlist &&
            allowedModels.size === 0 &&
            !allowAnyModel) {
            continue;
        }
        policies[pluginId] = {
            allowModelOverride,
            allowAnyModel,
            hasConfiguredAllowlist,
            allowedModels,
        };
    }
    return policies;
}
function authorizeFallbackModelOverride(params) {
    const pluginId = params.pluginId?.trim();
    if (!pluginId) {
        return {
            allowed: false,
            reason: "provider/model override requires plugin identity in fallback subagent runs.",
        };
    }
    const policy = params.policies[pluginId];
    if (!policy?.allowModelOverride) {
        return {
            allowed: false,
            reason: `plugin "${pluginId}" is not trusted for fallback provider/model override requests. ` +
                "See https://docs.openclaw.ai/plugins/sdk-runtime#api-runtime-subagent and search for: " +
                "plugins.entries.<id>.subagent.allowModelOverride",
        };
    }
    if (policy.allowAnyModel) {
        return { allowed: true };
    }
    if (policy.hasConfiguredAllowlist && policy.allowedModels.size === 0) {
        return {
            allowed: false,
            reason: `plugin "${pluginId}" configured subagent.allowedModels, but none of the entries normalized to a valid provider/model target.`,
        };
    }
    if (policy.allowedModels.size === 0) {
        return { allowed: true };
    }
    const requestedModelRef = resolvePluginSubagentRequestedModelRef(params);
    if (!requestedModelRef) {
        return {
            allowed: false,
            reason: "fallback provider/model overrides that use an allowlist must resolve to a canonical provider/model target.",
        };
    }
    if (policy.allowedModels.has(requestedModelRef)) {
        return { allowed: true };
    }
    return {
        allowed: false,
        reason: `model override "${requestedModelRef}" is not allowlisted for plugin "${pluginId}".`,
    };
}
// ── Internal gateway dispatch for plugin runtime ────────────────────
function hasAdminScope(client) {
    const scopes = Array.isArray(client?.connect?.scopes) ? client.connect.scopes : [];
    return scopes.includes(ADMIN_SCOPE);
}
function canClientUseModelOverride(client) {
    return hasAdminScope(client) || client?.internal?.allowModelOverride === true;
}
function canTrustedOfficialPluginRequestScopes(params) {
    if (!params.pluginId) {
        return false;
    }
    if (params.pluginOrigin === "bundled" || params.pluginTrustedOfficialInstall === true) {
        return true;
    }
    const registry = getActivePluginRegistry();
    const record = registry?.plugins.find((entry) => entry.id === params.pluginId);
    return record?.origin === "bundled" || record?.trustedOfficialInstall === true;
}
function resolveRuntimeNodeInvokeSyntheticScopes(params) {
    // Requested scopes may replace caller scopes, so only bundled or trusted official plugins qualify.
    return canTrustedOfficialPluginRequestScopes(params) ? params.requestedScopes : undefined;
}
export async function dispatchTrustedPluginGatewayMethod(method, params = {}, options, resolveGatewayContext) {
    const scope = getPluginRuntimeGatewayRequestScope();
    const pluginId = scope?.pluginId?.trim();
    if (!canTrustedOfficialPluginRequestScopes(scope ?? {})) {
        throw new Error("Gateway requests are only available to bundled or trusted official plugins.");
    }
    const syntheticScopes = normalizeOperatorScopeList(options?.scopes);
    return await dispatchGatewayMethodInProcess(method, params, {
        forceSyntheticClient: true,
        pluginRuntimeOwnerId: pluginId,
        resolveGatewayContext,
        ...(!scope?.client ? { operatorRoleActor: { kind: "system" } } : {}),
        ...(syntheticScopes ? { syntheticScopes } : {}),
        ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
}
const PLUGIN_SUBAGENT_SESSION_MESSAGES_MAX_LIMIT = 1000;
export function createGatewaySubagentRuntime(resolveGatewayContext, overridePolicies = {}) {
    const getSessionMessages = async (params) => {
        const scope = getPluginRuntimeGatewayRequestScope();
        const limit = params.limit == null || !Number.isFinite(params.limit)
            ? undefined
            : Math.min(PLUGIN_SUBAGENT_SESSION_MESSAGES_MAX_LIMIT, Math.max(1, Math.floor(params.limit)));
        const payload = await dispatchGatewayMethodInProcess("sessions.get", {
            key: params.sessionKey,
            ...(limit != null && { limit }),
        }, {
            resolveGatewayContext,
            ...(!scope?.client && canTrustedOfficialPluginRequestScopes(scope ?? {})
                ? { operatorRoleActor: { kind: "system" } }
                : {}),
        });
        return { messages: Array.isArray(payload?.messages) ? payload.messages : [] };
    };
    const subagentRuntime = {
        async run(params) {
            if (params.disableTools === true && (params.toolsAlsoAllow?.length ?? 0) > 0) {
                throw new Error("Tool-free plugin subagent runs cannot request additive tools.");
            }
            const pluginSubagentRequester = resolvePluginSubagentCompletionRequester(params.completionDelivery);
            const scope = getPluginRuntimeGatewayRequestScope();
            const pluginId = typeof scope?.pluginId === "string" && scope.pluginId.trim()
                ? scope.pluginId.trim()
                : undefined;
            const runtimePluginToolGrant = resolvePluginSubagentToolsAlsoAllow({
                pluginId,
                toolsAlsoAllow: params.toolsAlsoAllow,
            });
            const overrideRequested = Boolean(params.provider || params.model);
            const hasRequestScopeClient = Boolean(scope?.client);
            let allowOverride = hasRequestScopeClient && canClientUseModelOverride(scope?.client ?? null);
            let allowSyntheticModelOverride = false;
            if (overrideRequested && !allowOverride && !hasRequestScopeClient) {
                const fallbackAuth = authorizeFallbackModelOverride({
                    policies: overridePolicies,
                    pluginId: scope?.pluginId,
                    provider: params.provider,
                    model: params.model,
                });
                if (!fallbackAuth.allowed) {
                    throw new Error(fallbackAuth.reason);
                }
                allowOverride = true;
                allowSyntheticModelOverride = true;
            }
            if (overrideRequested && !allowOverride) {
                throw new Error("provider/model override is not authorized for this plugin subagent run.");
            }
            const payload = await dispatchGatewayMethodInProcess("agent", {
                sessionKey: params.sessionKey,
                message: params.message,
                deliver: params.deliver ?? false,
                ...(allowOverride && params.provider && { provider: params.provider }),
                ...(allowOverride && params.model && { model: params.model }),
                ...(params.extraSystemPrompt && { extraSystemPrompt: params.extraSystemPrompt }),
                ...(params.promptMode === "minimal" && { promptMode: params.promptMode }),
                ...(params.lane && { lane: params.lane }),
                ...(params.cwd && { cwd: params.cwd }),
                ...(params.lightContext === true && { bootstrapContextMode: "lightweight" }),
                // The gateway `agent` schema requires `idempotencyKey: NonEmptyString`,
                // so fall back to a generated UUID when the caller omits it. Without
                // this, plugin subagent runs (for example memory-core dreaming
                // narrative) silently fail schema validation at the gateway.
                idempotencyKey: params.idempotencyKey || randomUUID(),
            }, {
                allowSyntheticModelOverride,
                agentRunTracking: "plugin_subagent",
                ...(!scope?.client ? { operatorRoleActor: { kind: "system" } } : {}),
                ...(pluginId ? { pluginRuntimeOwnerId: pluginId } : {}),
                ...(pluginSubagentRequester ? { pluginSubagentRequester } : {}),
                ...(runtimePluginToolGrant ? { runtimePluginToolGrant } : {}),
                ...(params.disableTools === true ? { pluginSubagentToolsAllow: [] } : {}),
                resolveGatewayContext,
            });
            const runId = payload?.runId;
            if (typeof runId !== "string" || !runId) {
                throw new Error("Gateway agent method returned an invalid runId.");
            }
            const sessionKey = payload?.sessionKey?.trim() || params.sessionKey;
            const runtime = normalizePluginSubagentRunRuntime(payload?.runtime);
            return { runId, sessionKey, ...(runtime ? { runtime } : {}) };
        },
        async waitForRun(params) {
            const payload = await dispatchGatewayMethodInProcess("agent.wait", {
                runId: params.runId,
                ...(params.timeoutMs != null && { timeoutMs: params.timeoutMs }),
            }, { resolveGatewayContext });
            const { status: rawStatus, error, ...metadata } = payload;
            let status = rawStatus;
            if (status === "completed" || status === "succeeded") {
                status = "ok";
            }
            else if (status === "error" && error?.trim().toLowerCase() === "completed") {
                status = "ok";
            }
            if (status !== "ok" && status !== "error" && status !== "timeout" && status !== "pending") {
                throw new Error(`Gateway agent.wait returned unexpected status: ${rawStatus}`);
            }
            return {
                ...metadata,
                status,
                ...(status !== "ok" && error ? { error } : {}),
            };
        },
        getSessionMessages,
        async deleteSession(params) {
            const scope = getPluginRuntimeGatewayRequestScope();
            const pluginId = typeof scope?.pluginId === "string" && scope.pluginId.trim()
                ? scope.pluginId.trim()
                : undefined;
            const pluginOwnedCleanupOptions = pluginId
                ? {
                    pluginRuntimeOwnerId: pluginId,
                    ...(!hasAdminScope(scope?.client)
                        ? {
                            forceSyntheticClient: true,
                            syntheticScopes: [ADMIN_SCOPE],
                        }
                        : {}),
                }
                : undefined;
            await dispatchGatewayMethodInProcess("sessions.delete", {
                key: params.sessionKey,
                deleteTranscript: params.deleteTranscript ?? true,
            }, {
                ...pluginOwnedCleanupOptions,
                resolveGatewayContext,
                ...(!scope?.client && canTrustedOfficialPluginRequestScopes(scope ?? {})
                    ? { operatorRoleActor: { kind: "system" } }
                    : {}),
            });
        },
    };
    if (resolveGatewayContext) {
        bindGatewayContextResolver(subagentRuntime, resolveGatewayContext);
    }
    return subagentRuntime;
}
export function createGatewayNodesRuntime(resolveGatewayContext, runtimeLifetime) {
    const invokeNode = async (params, stream, signal = params.signal) => {
        const scope = getPluginRuntimeGatewayRequestScope();
        const pluginId = scope?.pluginId?.trim() || undefined;
        const requestedScopes = resolveRuntimeNodeInvokeSyntheticScopes({
            pluginId,
            pluginOrigin: scope?.pluginOrigin,
            pluginTrustedOfficialInstall: scope?.pluginTrustedOfficialInstall,
            requestedScopes: normalizeOperatorScopeList(params.scopes),
        });
        const callerScopes = stream && scope?.client
            ? (normalizeOperatorScopeList(scope.client.connect.scopes) ?? [])
            : undefined;
        if (callerScopes &&
            requestedScopes?.some((requestedScope) => !authorizeOperatorScopesForRequiredScope(requestedScope, callerScopes).allowed)) {
            throw new Error("Requested node scopes exceed the authenticated Gateway caller's authority.");
        }
        // Forced synthetic stream clients must retain their authenticated caller's exact scopes.
        const syntheticScopes = requestedScopes ?? callerScopes;
        return dispatchGatewayMethodInProcess("node.invoke", {
            nodeId: params.nodeId,
            command: params.command,
            ...(params.params !== undefined && { params: params.params }),
            timeoutMs: params.timeoutMs,
            idempotencyKey: params.idempotencyKey || randomUUID(),
            ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        }, {
            ...(pluginId ? { pluginRuntimeOwnerId: pluginId } : {}),
            nodeInvokeApprovalSessionKey: params.sessionKey,
            ...(syntheticScopes ? { syntheticScopes } : {}),
            ...(stream || syntheticScopes ? { forceSyntheticClient: true } : {}),
            ...(stream ? { nodeInvokeStream: stream } : {}),
            ...(signal ? { signal } : {}),
            resolveGatewayContext,
        });
    };
    return {
        async list(params) {
            const context = getInProcessGatewayRequestContext(resolveGatewayContext);
            const payload = await dispatchGatewayMethodInProcess("node.list", {}, {
                resolveGatewayContext: () => context,
            });
            const nodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
            const filteredNodes = params?.connected === true
                ? nodes.filter((node) => typeof node === "object" &&
                    node?.connected === true)
                : nodes;
            return { nodes: projectGatewayRuntimeNodes(filteredNodes, context) };
        },
        invoke: invokeNode,
        openDuplex: (params) => openGatewayNodeDuplex({ params, invokeNode, resolveGatewayContext, runtimeLifetime }),
    };
}
function createGatewayPluginRuntimeBindings(resolveGatewayContext, overridePolicies) {
    let active = true;
    const lifetime = new AbortController();
    const resolveBoundGatewayContext = resolveGatewayContext
        ? () => (active ? resolveGatewayContext() : undefined)
        : undefined;
    return {
        retire: () => {
            lifetime.abort(new Error("Plugin Gateway runtime retired; duplex invocation cancelled."));
            active = false;
        },
        runtime: {
            dispatchReplyFromConfig: async (params) => {
                const { dispatchLowLevelChannelReplyFromConfig } = await import("../auto-reply/reply/dispatch-from-config.js");
                const sessionWorkerPlacementContext = getInProcessGatewayRequestContext(resolveBoundGatewayContext);
                const run = async () => await dispatchLowLevelChannelReplyFromConfig({
                    ...params,
                    ...(sessionWorkerPlacementContext ? { sessionWorkerPlacementContext } : {}),
                });
                return resolveBoundGatewayContext
                    ? await withPluginRuntimeGatewayContextResolver(resolveBoundGatewayContext, run)
                    : await run();
            },
            gateway: {
                isAvailable: async () => hasInProcessGatewayContext(resolveBoundGatewayContext),
                request: (method, params, options) => dispatchTrustedPluginGatewayMethod(method, params, options, resolveBoundGatewayContext),
            },
            hooks: createGatewayHooksRuntime(resolveBoundGatewayContext),
            nodes: createGatewayNodesRuntime(resolveBoundGatewayContext, lifetime.signal),
            subagent: createGatewaySubagentRuntime(resolveBoundGatewayContext, overridePolicies),
        },
    };
}
// ── Plugin loading ──────────────────────────────────────────────────
function createGatewayPluginRegistrationLogger(params) {
    const logger = createPluginRuntimeLoaderLogger();
    if (params?.suppressInfoLogs !== true) {
        return logger;
    }
    return {
        ...logger,
        info: (_message) => undefined,
    };
}
export function loadGatewayPlugins(params) {
    const started = performance.now();
    const allowProcessHomeSessionCatalogs = allowsProcessHomeSessionScan();
    const activationAutoEnabled = params.activationSourceConfig !== undefined && params.autoEnabledReasons === undefined
        ? applyPluginAutoEnable({
            config: params.activationSourceConfig,
            env: process.env,
            ...(params.pluginLookUpTable?.manifestRegistry
                ? { manifestRegistry: params.pluginLookUpTable.manifestRegistry }
                : {}),
            discovery: params.pluginLookUpTable?.discovery,
            ambientEnvTriggers: params.ambientEnvTriggers,
        })
        : undefined;
    const autoEnableMs = performance.now() - started;
    const autoEnabled = params.activationSourceConfig !== undefined || params.autoEnabledReasons !== undefined
        ? {
            config: params.cfg,
            autoEnabledReasons: params.autoEnabledReasons ?? activationAutoEnabled?.autoEnabledReasons ?? {},
        }
        : applyPluginAutoEnable({
            config: params.cfg,
            env: process.env,
            manifestRegistry: params.pluginLookUpTable?.manifestRegistry,
            discovery: params.pluginLookUpTable?.discovery,
            ambientEnvTriggers: params.ambientEnvTriggers,
        });
    const resolvedConfigMs = performance.now() - started;
    const resolvedConfig = autoEnabled.config;
    const pluginIds = params.pluginIds ?? [
        ...(params.pluginLookUpTable ??
            loadPluginLookUpTable({
                config: resolvedConfig,
                activationSourceConfig: params.activationSourceConfig,
                workspaceDir: params.workspaceDir,
                env: process.env,
                ambientEnvTriggers: params.ambientEnvTriggers,
            })).startup.pluginIds,
    ];
    const pluginIdsMs = performance.now() - started;
    const metadataSnapshot = params.pluginMetadataSnapshot ??
        getCurrentPluginMetadataSnapshot({
            config: params.cfg,
            workspaceDir: params.workspaceDir,
        });
    const loaderMetadata = metadataSnapshot ?? params.pluginLookUpTable;
    const loadContext = {
        rawConfig: params.cfg,
        config: resolvedConfig,
        activationSourceConfig: params.activationSourceConfig ?? params.cfg,
        autoEnabledReasons: autoEnabled.autoEnabledReasons,
        workspaceDir: params.workspaceDir,
        env: process.env,
        logger: createGatewayPluginRegistrationLogger({
            suppressInfoLogs: params.suppressPluginInfoLogs,
        }),
        preferBuiltPluginArtifacts: true,
        metadataSnapshot,
        ...(loaderMetadata
            ? {
                manifestRegistry: loaderMetadata.manifestRegistry,
                installRecords: extractPluginInstallRecordsFromInstalledPluginIndex(loaderMetadata.index),
            }
            : {}),
    };
    if (pluginIds.length === 0) {
        const pluginRegistry = createEmptyPluginRegistry();
        // An empty startup registry still owns the artifact policy for later capability loads.
        setPluginRuntimeLoadContext(pluginRegistry, loadContext);
        activatePluginRegistry(pluginRegistry, null, "gateway-bindable", params.workspaceDir);
        params.startupTrace?.detail("plugins.gateway-load", [
            ["autoEnableMs", autoEnableMs],
            ["resolvedConfigMs", resolvedConfigMs],
            ["pluginIdsMs", pluginIdsMs],
            ["loadMs", 0],
            ["pluginIds", "0"],
            ["pluginCount", 0],
            ["gatewayHandlerCount", 0],
        ]);
        return {
            pluginRegistry,
            gatewayMethods: [...params.baseMethods],
            retireGatewayRuntimeBindings: () => { },
        };
    }
    const beforeLoad = performance.now();
    const loaderStatsBefore = getPluginModuleLoaderStats();
    const gatewayRuntimeBindings = createGatewayPluginRuntimeBindings(params.resolveGatewayContext, resolvePluginSubagentOverridePolicies(resolvedConfig));
    const pluginRegistry = loadAndActivateRootPluginRegistry({
        ...buildPluginRuntimeLoadOptions(loadContext),
        // Startup registration stays scoped; later capability loads use the complete bound generation.
        manifestRegistry: params.pluginLookUpTable?.manifestRegistry ?? loadContext.manifestRegistry,
        allowProcessHomeSessionCatalogs,
        onlyPluginIds: pluginIds,
        coreGatewayHandlers: params.coreGatewayHandlers,
        coreGatewayMethodNames: params.coreGatewayMethodNames,
        hostServices: params.hostServices,
        runtimeOptions: {
            allowGatewaySubagentBinding: true,
            ...gatewayRuntimeBindings.runtime,
        },
        channelPluginLoadIntent: params.channelPluginLoadIntent,
        startupTrace: params.startupTrace,
    });
    setPluginRuntimeLoadContext(pluginRegistry, loadContext);
    const loadMs = performance.now() - beforeLoad;
    const loaderStatsAfter = getPluginModuleLoaderStats();
    const pluginMethods = Object.keys(pluginRegistry.gatewayHandlers);
    const gatewayMethods = uniqueStrings([...params.baseMethods, ...pluginMethods]);
    params.startupTrace?.detail("plugins.gateway-load", [
        ["autoEnableMs", autoEnableMs],
        ["resolvedConfigMs", resolvedConfigMs],
        ["pluginIdsMs", pluginIdsMs],
        ["loadMs", loadMs],
        ["pluginIds", String(pluginIds.length)],
        ["pluginCount", pluginIds.length],
        ["gatewayHandlers", String(pluginMethods.length)],
        ["gatewayHandlerCount", pluginMethods.length],
        ["loaderCallsCount", loaderStatsAfter.calls - loaderStatsBefore.calls],
        ["loaderNativeHitsCount", loaderStatsAfter.nativeHits - loaderStatsBefore.nativeHits],
        ["loaderNativeMissesCount", loaderStatsAfter.nativeMisses - loaderStatsBefore.nativeMisses],
        [
            "loaderSourceTransformForcedCount",
            loaderStatsAfter.sourceTransformForced - loaderStatsBefore.sourceTransformForced,
        ],
        [
            "loaderSourceTransformFallbacksCount",
            loaderStatsAfter.sourceTransformFallbacks - loaderStatsBefore.sourceTransformFallbacks,
        ],
        [
            "loaderTopSourceTransformTargets",
            loaderStatsAfter.topSourceTransformTargets
                .slice(0, 3)
                .map((entry) => `${entry.count}:${entry.target}`)
                .join(","),
        ],
    ]);
    return {
        pluginRegistry,
        gatewayMethods,
        retireGatewayRuntimeBindings: gatewayRuntimeBindings.retire,
    };
}
