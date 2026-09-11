import { isDeepStrictEqual } from "node:util";
import { resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import { ensureAuthProfileStore } from "../agents/auth-profiles/store.js";
import { resolveCliAuthBindingFingerprint, resolveCliRuntimeArtifactFingerprint, resolveCliRuntimeOwnerFingerprint, } from "../agents/cli-auth-epoch.js";
import { fingerprintAuthProfileOwnerShape, fingerprintAuthProfileCredential, fingerprintAwsSdkRuntimeOwner, fingerprintOpaqueRuntimeOwner, fingerprintResolvedAuthProfileCredential, fingerprintResolvedProviderAuth, } from "../agents/execution-auth-binding.js";
import { getRegisteredAgentHarness } from "../agents/harness/registry.js";
import { resolveAgentHarnessOwnerPluginIds } from "../agents/harness/runtime-plugin.js";
import { resolveApiKeyForProviderCore } from "../agents/model-auth.js";
import { normalizePluginsConfig } from "../plugins/config-state.js";
import { passesManifestOwnerBasePolicy } from "../plugins/manifest-owner-policy.js";
import { loadPluginRegistrySnapshot } from "../plugins/plugin-registry.js";
import { fingerprintPluginRuntimeArtifact, } from "../plugins/plugin-runtime-artifact-identity.js";
import { resolveOwningPluginIdsForModelRefs, resolveOwningPluginIdsForProviderRef, } from "../plugins/providers.js";
import { projectInferenceRoute, resolveSystemAgentConfiguredRouteFromConfig, } from "./inference-route.js";
/** Exact child harness artifact every verified embedded OpenClaw call must carry. */
export function resolveSystemAgentExpectedAgentHarnessRuntimeArtifact(binding) {
    if (binding.execution.runner !== "embedded" ||
        binding.execution.agentHarnessRuntimeOverride === "openclaw") {
        return undefined;
    }
    const harnessId = binding.execution.agentHarnessRuntimeOverride;
    const artifactId = binding.auth.runtimeArtifactId?.trim();
    const fingerprint = binding.auth.runtimeArtifactFingerprint;
    if (binding.auth.agentHarnessId !== harnessId || !artifactId || !fingerprint) {
        throw new Error("The verified inference harness artifact is incomplete.");
    }
    return {
        harnessId,
        artifact: { id: artifactId, fingerprint },
    };
}
async function validateAgentHarnessRuntimeArtifact(params) {
    try {
        if (params.deps.validateAgentHarnessRuntimeArtifact) {
            return await params.deps.validateAgentHarnessRuntimeArtifact({
                harnessId: params.harnessId,
                artifact: params.artifact,
            });
        }
        const harness = getRegisteredAgentHarness(params.harnessId)?.harness;
        return (await harness?.runtimeArtifact?.validate(params.artifact)) === true;
    }
    catch {
        return false;
    }
}
async function resolveAgentHarnessAuthBindingFingerprint(params) {
    const input = {
        harnessId: params.harnessId,
        authProfileId: params.authProfileId,
        authProfileStore: params.authProfileStore,
        agentDir: params.agentDir,
        config: params.config,
    };
    if (params.deps.resolveAgentHarnessAuthBindingFingerprint) {
        return params.deps.resolveAgentHarnessAuthBindingFingerprint(input);
    }
    return getRegisteredAgentHarness(params.harnessId)?.harness.authBinding?.fingerprint(input);
}
function systemAgentRouteIdentity(route) {
    const { runConfig: _runConfig, authProfileId: _authProfileId, ...identity } = route;
    return identity;
}
async function resolveCurrentRuntimeOwnerFingerprint(params) {
    if (params.route.runner === "cli") {
        if (params.kind !== "cli-runtime") {
            return undefined;
        }
        const resolveOwner = params.deps.resolveCliRuntimeOwnerFingerprint ?? resolveCliRuntimeOwnerFingerprint;
        return resolveOwner({
            provider: params.route.provider,
            config: params.route.runConfig,
            agentDir: params.route.agentDir,
            agentId: params.route.agentId,
            runtimeOwnerId: params.runtimeOwnerId,
            ...(params.authProfileId ? { authProfileId: params.authProfileId } : {}),
            ...(params.skipLocalCredential ? { skipLocalCredential: true } : {}),
            ...(params.runtimeArtifactFingerprint
                ? { runtimeArtifactFingerprint: params.runtimeArtifactFingerprint }
                : {}),
        });
    }
    let authProfileOwnerFingerprint;
    if (params.authProfileId) {
        const ensureStore = params.deps.ensureAuthProfileStore ?? ensureAuthProfileStore;
        const store = ensureStore(params.route.agentDir, {
            readOnly: true,
            allowKeychainPrompt: false,
            config: params.route.runConfig,
            externalCliProviderIds: [params.route.provider],
        });
        authProfileOwnerFingerprint = fingerprintAuthProfileOwnerShape({
            profileId: params.authProfileId,
            credential: store.profiles[params.authProfileId],
        });
        if (!authProfileOwnerFingerprint) {
            return undefined;
        }
    }
    if (params.kind === "plugin-harness") {
        if (params.route.agentHarnessRuntimeOverride === "openclaw") {
            return undefined;
        }
        return fingerprintOpaqueRuntimeOwner({
            kind: "plugin-harness",
            runner: "embedded",
            provider: params.route.provider,
            backendId: params.route.agentHarnessRuntimeOverride,
            ...(params.runtimeArtifactFingerprint
                ? { runtimeArtifactFingerprint: params.runtimeArtifactFingerprint }
                : {}),
            ...(params.authProfileId ? { authProfileId: params.authProfileId } : {}),
            ...(authProfileOwnerFingerprint ? { authProfileOwnerFingerprint } : {}),
        });
    }
    if (params.kind !== "aws-sdk") {
        return undefined;
    }
    const resolveAuth = params.deps.resolveApiKeyForProvider ?? resolveApiKeyForProviderCore;
    const auth = await resolveAuth({
        provider: params.route.provider,
        cfg: params.route.runConfig,
        agentDir: params.route.agentDir,
        workspaceDir: resolveAgentWorkspaceDir(params.route.runConfig, params.route.agentId, process.env),
        ...(params.authProfileId
            ? { profileId: params.authProfileId, lockedProfile: true }
            : {}),
        secretSentinels: true,
    });
    if (params.authProfileId && auth.profileId !== params.authProfileId) {
        return undefined;
    }
    return fingerprintAwsSdkRuntimeOwner({
        provider: params.route.provider,
        backendId: params.route.agentHarnessRuntimeOverride,
        auth,
    });
}
function projectRelevantPlugins(config, route, ownerPluginIds) {
    if (!route || ownerPluginIds.length === 0) {
        return undefined;
    }
    const normalizedPlugins = normalizePluginsConfig(config.plugins);
    return Object.fromEntries(ownerPluginIds.map((id) => [
        id,
        {
            active: passesManifestOwnerBasePolicy({
                plugin: { id },
                normalizedConfig: normalizedPlugins,
            }),
            entry: normalizedPlugins.entries[id],
        },
    ]));
}
function projectOwnerPluginRuntime(record) {
    return {
        pluginId: record.pluginId,
        origin: record.origin,
        rootDir: record.rootDir,
        manifestPath: record.manifestPath,
        manifestHash: record.manifestHash,
        source: record.source ?? null,
        packageName: record.packageName ?? null,
        packageVersion: record.packageVersion ?? null,
        installRecordHash: record.installRecordHash ?? null,
        packageJson: record.packageJson
            ? { path: record.packageJson.path, hash: record.packageJson.hash }
            : null,
    };
}
// Plugin ids alone survive an in-place runtime replacement. Bind the selected
// installed source and package identity so a stale inference proof cannot write.
function projectOwnerPluginRuntimes(params) {
    if (params.ownerPluginIds.length === 0) {
        return [];
    }
    const loadRegistry = params.deps.loadPluginRegistrySnapshot ?? loadPluginRegistrySnapshot;
    const workspaceDir = resolveAgentWorkspaceDir(params.config, params.route.agentId, process.env);
    const registry = loadRegistry({ config: params.config, workspaceDir, env: process.env });
    const recordsById = new Map(registry.plugins.map((record) => [record.pluginId, record]));
    return params.ownerPluginIds.map((pluginId) => {
        const record = recordsById.get(pluginId);
        if (!record) {
            throw new Error(`The inference owner plugin ${pluginId} is not installed.`);
        }
        return projectOwnerPluginRuntime(record);
    });
}
function projectOwnerPluginArtifacts(params) {
    if (params.ownerPluginIds.length === 0) {
        return [];
    }
    const loadRegistry = params.deps.loadPluginRegistrySnapshot ?? loadPluginRegistrySnapshot;
    const fingerprintArtifact = params.deps.fingerprintPluginRuntimeArtifact ?? fingerprintPluginRuntimeArtifact;
    const workspaceDir = resolveAgentWorkspaceDir(params.config, params.route.agentId, process.env);
    const registry = loadRegistry({ config: params.config, workspaceDir, env: process.env });
    const recordsById = new Map(registry.plugins.map((record) => [record.pluginId, record]));
    return params.ownerPluginIds.map((pluginId) => {
        const record = recordsById.get(pluginId);
        if (!record) {
            throw new Error(`The inference owner plugin ${pluginId} is not installed.`);
        }
        return {
            pluginId,
            fingerprint: fingerprintArtifact({
                pluginId,
                origin: record.origin,
                rootDir: record.rootDir,
                ...(record.source ? { source: record.source } : {}),
                ...(record.packageBuild ? { packageBuild: record.packageBuild } : {}),
            }),
        };
    });
}
async function projectVerifiedExecutionFingerprint(config, route, ownerPluginIds, deps) {
    const projection = await projectInferenceRoute(config, route.agentId, deps);
    return {
        route: projection.route
            ? (() => {
                const { authProfileId: _authProfileId, ...routeWithoutAuthProfile } = projection.route;
                return routeWithoutAuthProfile;
            })()
            : null,
        defaultSelection: projection.defaultSelection,
        auth: projection.auth,
        models: projection.models,
        defaults: projection.defaults,
        ...(projection.agent === undefined ? {} : { agent: projection.agent }),
        plugins: projectRelevantPlugins(config, projection.route, ownerPluginIds),
        ownerPluginRuntimes: projectOwnerPluginRuntimes({
            config,
            route,
            ownerPluginIds,
            deps,
        }),
    };
}
function resolveRouteHarnessOwnerPluginIds(config, route) {
    if (route.runner !== "embedded" ||
        !route.agentHarnessRuntimeOverride ||
        route.agentHarnessRuntimeOverride === "openclaw") {
        return [];
    }
    const workspaceDir = resolveAgentWorkspaceDir(config, route.agentId, process.env);
    return resolveAgentHarnessOwnerPluginIds({
        runtime: route.agentHarnessRuntimeOverride,
        provider: route.provider,
        config,
        workspaceDir,
    });
}
function resolveRouteOwnerPluginIds(config, route) {
    const workspaceDir = resolveAgentWorkspaceDir(config, route.agentId, process.env);
    return [
        ...resolveOwningPluginIdsForModelRefs({
            models: [route.modelLabel],
            config,
            workspaceDir,
            env: process.env,
        }),
        ...(resolveOwningPluginIdsForProviderRef({
            provider: route.provider,
            config,
            workspaceDir,
            env: process.env,
        }) ?? []),
        ...resolveRouteHarnessOwnerPluginIds(config, route),
    ]
        .filter((id, index, ids) => ids.indexOf(id) === index)
        .toSorted();
}
/** Capture once immediately before a live setup turn. */
export function captureSystemAgentOwnerPluginArtifacts(params) {
    const deps = params.deps ?? {};
    const ownerPluginIds = resolveRouteOwnerPluginIds(params.config, params.executionRoute);
    return {
        ownerPluginIds,
        ownerPluginArtifacts: projectOwnerPluginArtifacts({
            config: params.config,
            route: params.executionRoute,
            ownerPluginIds,
            deps,
        }),
    };
}
async function resolveCurrentAuthFingerprint(params) {
    if (params.route.runner === "cli") {
        const resolveBinding = params.deps.resolveCliAuthBindingFingerprint ?? resolveCliAuthBindingFingerprint;
        let resolvedAuth;
        if (params.authProfileId) {
            const ensureStore = params.deps.ensureAuthProfileStore ?? ensureAuthProfileStore;
            const store = ensureStore(params.route.agentDir, {
                readOnly: true,
                allowKeychainPrompt: false,
                config: params.route.runConfig,
                externalCliProviderIds: [params.route.provider],
            });
            const authCredential = store.profiles[params.authProfileId];
            const needsMaterializedSecret = (authCredential?.type === "api_key" && !authCredential.key) ||
                (authCredential?.type === "token" && !authCredential.token);
            if (needsMaterializedSecret) {
                const resolveAuth = params.deps.resolveApiKeyForProvider ?? resolveApiKeyForProviderCore;
                resolvedAuth = await resolveAuth({
                    provider: params.route.provider,
                    cfg: params.route.runConfig,
                    agentDir: params.route.agentDir,
                    workspaceDir: resolveAgentWorkspaceDir(params.route.runConfig, params.route.agentId, process.env),
                    profileId: params.authProfileId,
                    lockedProfile: true,
                    // The CLI bridge hashed the raw resolved value it forwarded. A
                    // sentinel would describe the reference, not the executed secret.
                    secretSentinels: false,
                });
                if (resolvedAuth.profileId !== params.authProfileId ||
                    !resolvedAuth.apiKey ||
                    !authCredential) {
                    return undefined;
                }
            }
        }
        return resolveBinding({
            provider: params.route.provider,
            config: params.route.runConfig,
            agentDir: params.route.agentDir,
            ...(params.authProfileId ? { authProfileId: params.authProfileId } : {}),
            ...(resolvedAuth ? { resolvedAuth } : {}),
            ...(params.skipLocalCredential ? { skipLocalCredential: true } : {}),
        });
    }
    if (params.authProfileId) {
        const ensureStore = params.deps.ensureAuthProfileStore ?? ensureAuthProfileStore;
        const store = ensureStore(params.route.agentDir, {
            readOnly: true,
            allowKeychainPrompt: false,
            config: params.route.runConfig,
            externalCliProviderIds: [params.route.provider],
        });
        const credential = store.profiles[params.authProfileId];
        if (!credential) {
            return undefined;
        }
        if (credential.type === "oauth" ||
            (params.route.runner === "embedded" &&
                params.route.agentHarnessRuntimeOverride !== "openclaw")) {
            if (credential.type === "oauth") {
                return fingerprintAuthProfileCredential({
                    profileId: params.authProfileId,
                    credential,
                });
            }
            const harnessId = params.route.agentHarnessRuntimeOverride;
            const harness = getRegisteredAgentHarness(harnessId)?.harness;
            if (harness?.authBootstrap === "harness") {
                return resolveAgentHarnessAuthBindingFingerprint({
                    harnessId,
                    authProfileId: params.authProfileId,
                    authProfileStore: store,
                    agentDir: params.route.agentDir,
                    config: params.route.runConfig,
                    deps: params.deps,
                });
            }
            if (!params.modelId || !params.modelApi) {
                return undefined;
            }
            const resolveAuth = params.deps.resolveApiKeyForProvider ?? resolveApiKeyForProviderCore;
            const auth = await resolveAuth({
                provider: params.route.provider,
                cfg: params.route.runConfig,
                agentDir: params.route.agentDir,
                workspaceDir: resolveAgentWorkspaceDir(params.route.runConfig, params.route.agentId, process.env),
                profileId: params.authProfileId,
                lockedProfile: true,
                modelId: params.modelId,
                modelApi: params.modelApi,
                secretSentinels: false,
            });
            if (auth.profileId !== params.authProfileId || !auth.apiKey) {
                return undefined;
            }
            return fingerprintResolvedAuthProfileCredential({
                profileId: params.authProfileId,
                credential,
                resolvedAuth: auth,
            });
        }
    }
    // Credential selection is transport-sensitive. Reuse the facts from the
    // successful run so this authority hot path cannot pick a different owner.
    if (!params.modelId || !params.modelApi) {
        return undefined;
    }
    const resolveAuth = params.deps.resolveApiKeyForProvider ?? resolveApiKeyForProviderCore;
    const auth = await resolveAuth({
        provider: params.route.provider,
        cfg: params.route.runConfig,
        agentDir: params.route.agentDir,
        workspaceDir: resolveAgentWorkspaceDir(params.route.runConfig, params.route.agentId, process.env),
        ...(params.authProfileId
            ? { profileId: params.authProfileId, lockedProfile: true }
            : {}),
        modelId: params.modelId,
        modelApi: params.modelApi,
        secretSentinels: true,
    });
    if (params.authProfileId && auth.profileId !== params.authProfileId) {
        return undefined;
    }
    return fingerprintResolvedProviderAuth(auth);
}
export async function createSystemAgentVerifiedInferenceBinding(params) {
    const deps = params.deps ?? {};
    const runConfig = structuredClone(params.executionRoute.runConfig);
    const configuredExecution = {
        ...params.executionRoute,
        runConfig,
    };
    const authProfileId = params.auth.authProfileId ?? configuredExecution.authProfileId;
    const modelId = params.auth.modelId?.trim();
    const modelApi = params.auth.modelApi?.trim();
    if (authProfileId) {
        configuredExecution.authProfileId = authProfileId;
    }
    const proofKind = params.auth.runtimeOwnerFingerprint ? "runtime-owner" : "credential";
    if ((params.auth.authFingerprint && params.auth.runtimeOwnerFingerprint) ||
        (!params.auth.authFingerprint && !params.auth.runtimeOwnerFingerprint)) {
        throw new Error("The successful inference run did not report one exact execution owner.");
    }
    const runtimeOwnerId = params.auth.runtimeOwnerId?.trim();
    if (proofKind === "runtime-owner" && (!params.auth.runtimeOwnerKind || !runtimeOwnerId)) {
        throw new Error("The successful inference run did not report its exact runtime owner.");
    }
    let successfulHarnessId;
    if (configuredExecution.runner === "embedded") {
        const configuredHarnessId = configuredExecution.agentHarnessRuntimeOverride?.trim();
        const reportedHarnessId = params.auth.agentHarnessId?.trim();
        if ((!configuredHarnessId || configuredHarnessId === "auto") && !reportedHarnessId) {
            throw new Error("The successful inference run did not report its exact agent harness.");
        }
        if (reportedHarnessId &&
            configuredHarnessId &&
            configuredHarnessId !== "auto" &&
            reportedHarnessId !== configuredHarnessId) {
            throw new Error(`The successful inference run used agent harness "${reportedHarnessId}" instead of "${configuredHarnessId}".`);
        }
        successfulHarnessId = reportedHarnessId ?? configuredHarnessId;
    }
    const execution = configuredExecution.runner === "embedded"
        ? {
            ...configuredExecution,
            agentHarnessRuntimeOverride: successfulHarnessId,
        }
        : configuredExecution;
    let currentRuntimeArtifactFingerprint;
    if (execution.runner === "cli") {
        if (!params.auth.runtimeArtifactFingerprint || !params.auth.runtimeArtifactId?.trim()) {
            throw new Error("The successful CLI inference run did not report its runtime artifact.");
        }
        const resolveArtifact = deps.resolveCliRuntimeArtifactFingerprint ?? resolveCliRuntimeArtifactFingerprint;
        currentRuntimeArtifactFingerprint = await resolveArtifact({
            provider: execution.provider,
            config: execution.runConfig,
            agentId: execution.agentId,
            runtimeArtifactId: params.auth.runtimeArtifactId.trim(),
        });
        if (currentRuntimeArtifactFingerprint !== params.auth.runtimeArtifactFingerprint) {
            throw new Error("The successful CLI runtime artifact is no longer active.");
        }
    }
    const pluginHarnessId = execution.runner === "embedded" && successfulHarnessId !== "openclaw"
        ? successfulHarnessId
        : undefined;
    if (pluginHarnessId) {
        if (params.auth.runtimeOwnerKind !== "plugin-harness" ||
            runtimeOwnerId !== pluginHarnessId ||
            !params.auth.runtimeArtifactId?.trim() ||
            !params.auth.runtimeArtifactFingerprint) {
            throw new Error("The successful inference harness did not report its exact runtime artifact.");
        }
        const artifact = {
            id: params.auth.runtimeArtifactId.trim(),
            fingerprint: params.auth.runtimeArtifactFingerprint,
        };
        if (!(await validateAgentHarnessRuntimeArtifact({ harnessId: pluginHarnessId, artifact, deps }))) {
            throw new Error("The successful inference harness runtime artifact is no longer active.");
        }
        currentRuntimeArtifactFingerprint = artifact.fingerprint;
    }
    const currentAuthFingerprint = await (proofKind === "runtime-owner"
        ? resolveCurrentRuntimeOwnerFingerprint({
            route: execution,
            kind: params.auth.runtimeOwnerKind,
            runtimeOwnerId: params.auth.runtimeOwnerId,
            ...(authProfileId ? { authProfileId } : {}),
            ...(params.auth.skipLocalCredential ? { skipLocalCredential: true } : {}),
            ...(currentRuntimeArtifactFingerprint
                ? { runtimeArtifactFingerprint: currentRuntimeArtifactFingerprint }
                : {}),
            deps,
        })
        : resolveCurrentAuthFingerprint({
            route: execution,
            ...(authProfileId ? { authProfileId } : {}),
            ...(modelId ? { modelId } : {}),
            ...(modelApi ? { modelApi } : {}),
            ...(params.auth.skipLocalCredential ? { skipLocalCredential: true } : {}),
            deps,
        }));
    const reportedAuthFingerprint = params.auth.authFingerprint ?? params.auth.runtimeOwnerFingerprint;
    if (!currentAuthFingerprint || reportedAuthFingerprint !== currentAuthFingerprint) {
        throw new Error("The successful inference credential is no longer the active route owner.");
    }
    const authFingerprint = reportedAuthFingerprint;
    if (!authFingerprint) {
        throw new Error("The successful inference run did not report an execution owner.");
    }
    if (pluginHarnessId &&
        resolveRouteHarnessOwnerPluginIds(params.configuredRoute.runConfig, execution).length === 0) {
        throw new Error("The successful inference harness has no trusted manifest owner.");
    }
    const ownerPluginArtifactSnapshot = captureSystemAgentOwnerPluginArtifacts({
        config: params.configuredRoute.runConfig,
        executionRoute: execution,
        deps,
    });
    const { ownerPluginIds, ownerPluginArtifacts } = ownerPluginArtifactSnapshot;
    return {
        configuredRoute: systemAgentRouteIdentity(params.configuredRoute),
        execution,
        executionFingerprint: await projectVerifiedExecutionFingerprint(params.configuredRoute.runConfig, execution, ownerPluginIds, deps),
        ownerPluginIds,
        ownerPluginArtifacts,
        auth: {
            ...(authProfileId ? { authProfileId } : {}),
            ...(successfulHarnessId ? { agentHarnessId: successfulHarnessId } : {}),
            ...(modelId ? { modelId } : {}),
            ...(modelApi ? { modelApi } : {}),
            authFingerprint,
            ...(proofKind === "runtime-owner" ? { proofKind } : {}),
            ...(params.auth.runtimeOwnerKind ? { runtimeOwnerKind: params.auth.runtimeOwnerKind } : {}),
            ...(runtimeOwnerId ? { runtimeOwnerId } : {}),
            ...(params.auth.runtimeArtifactFingerprint
                ? { runtimeArtifactFingerprint: params.auth.runtimeArtifactFingerprint }
                : {}),
            ...(params.auth.runtimeArtifactId
                ? { runtimeArtifactId: params.auth.runtimeArtifactId.trim() }
                : {}),
            ...(params.auth.skipLocalCredential ? { skipLocalCredential: true } : {}),
        },
    };
}
/** Re-hash plugin-owned runtime files only at a persistent side-effect boundary. */
export async function hasCurrentSystemAgentOwnerPluginArtifacts(binding, deps = {}) {
    const readSnapshot = deps.readConfigFileSnapshot ?? (await import("../config/config.js")).readConfigFileSnapshot;
    const snapshot = await readSnapshot();
    if (!snapshot.exists || !snapshot.valid) {
        return false;
    }
    const config = snapshot.runtimeConfig ?? snapshot.config;
    try {
        const ownerPluginIds = resolveRouteOwnerPluginIds(config, binding.execution);
        if (!isDeepStrictEqual(ownerPluginIds, binding.ownerPluginIds)) {
            return false;
        }
        return isDeepStrictEqual(projectOwnerPluginArtifacts({
            config,
            route: binding.execution,
            ownerPluginIds,
            deps,
        }), binding.ownerPluginArtifacts);
    }
    catch {
        return false;
    }
}
/**
 * Re-check authored route ownership, then return only the frozen verified run.
 * Workspace/channel changes are excluded; broad plugin/env/tool config cannot
 * switch this frozen run, while relevant runtime plugin membership and the
 * actual selected credential are checked explicitly.
 */
async function resolveSystemAgentVerifiedInferenceStateInternal(binding, deps = {}) {
    const readSnapshot = deps.readConfigFileSnapshot ?? (await import("../config/config.js")).readConfigFileSnapshot;
    const snapshot = await readSnapshot();
    if (!snapshot.exists || !snapshot.valid) {
        return null;
    }
    const config = snapshot.runtimeConfig ?? snapshot.config;
    const currentRoute = await resolveSystemAgentConfiguredRouteFromConfig(config, binding.execution.agentId, deps);
    if (!currentRoute ||
        !isDeepStrictEqual(systemAgentRouteIdentity(currentRoute), binding.configuredRoute)) {
        return null;
    }
    // Keep the live-tested runner/harness selection frozen, but reproject its
    // owner through current config so policy/backend changes cannot reuse proof.
    const currentExecution = {
        ...binding.execution,
        runConfig: currentRoute.runConfig,
    };
    let currentOwnerPluginIds;
    let currentFingerprint;
    try {
        currentOwnerPluginIds = resolveRouteOwnerPluginIds(config, currentExecution);
        if (!isDeepStrictEqual(currentOwnerPluginIds, binding.ownerPluginIds)) {
            return null;
        }
        currentFingerprint = await projectVerifiedExecutionFingerprint(config, currentExecution, currentOwnerPluginIds, deps);
    }
    catch {
        return null;
    }
    if (!isDeepStrictEqual(currentFingerprint, binding.executionFingerprint)) {
        return null;
    }
    if (binding.execution.runner === "embedded" &&
        binding.auth.agentHarnessId !== binding.execution.agentHarnessRuntimeOverride) {
        return null;
    }
    let currentRuntimeArtifactFingerprint;
    if (binding.execution.runner === "cli") {
        const resolveArtifact = deps.resolveCliRuntimeArtifactFingerprint ?? resolveCliRuntimeArtifactFingerprint;
        currentRuntimeArtifactFingerprint = await resolveArtifact({
            provider: currentExecution.provider,
            config: currentExecution.runConfig,
            agentId: currentExecution.agentId,
            runtimeArtifactId: binding.auth.runtimeArtifactId,
        }).catch(() => undefined);
        if (currentRuntimeArtifactFingerprint !== binding.auth.runtimeArtifactFingerprint) {
            return null;
        }
    }
    else if (binding.execution.runner === "embedded" &&
        binding.execution.agentHarnessRuntimeOverride !== "openclaw") {
        const harnessId = binding.execution.agentHarnessRuntimeOverride;
        const artifactId = binding.auth.runtimeArtifactId?.trim();
        const artifactFingerprint = binding.auth.runtimeArtifactFingerprint;
        if (!harnessId || !artifactId || !artifactFingerprint) {
            return null;
        }
        if (!(await validateAgentHarnessRuntimeArtifact({
            harnessId,
            artifact: { id: artifactId, fingerprint: artifactFingerprint },
            deps,
        }))) {
            return null;
        }
        currentRuntimeArtifactFingerprint = artifactFingerprint;
    }
    const currentAuthFingerprint = await (binding.auth.proofKind === "runtime-owner"
        ? resolveCurrentRuntimeOwnerFingerprint({
            route: currentExecution,
            kind: binding.auth.runtimeOwnerKind,
            runtimeOwnerId: binding.auth.runtimeOwnerId,
            ...(binding.auth.authProfileId ? { authProfileId: binding.auth.authProfileId } : {}),
            ...(binding.auth.skipLocalCredential ? { skipLocalCredential: true } : {}),
            ...(currentRuntimeArtifactFingerprint
                ? { runtimeArtifactFingerprint: currentRuntimeArtifactFingerprint }
                : {}),
            deps,
        })
        : resolveCurrentAuthFingerprint({
            route: currentExecution,
            ...(binding.auth.authProfileId ? { authProfileId: binding.auth.authProfileId } : {}),
            ...(binding.auth.modelId ? { modelId: binding.auth.modelId } : {}),
            ...(binding.auth.modelApi ? { modelApi: binding.auth.modelApi } : {}),
            ...(binding.auth.skipLocalCredential ? { skipLocalCredential: true } : {}),
            deps,
        })).catch(() => undefined);
    if (currentAuthFingerprint !== binding.auth.authFingerprint) {
        return null;
    }
    return { config, route: binding.execution };
}
export async function resolveSystemAgentVerifiedInferenceState(binding, deps = {}) {
    return resolveSystemAgentVerifiedInferenceStateInternal(binding, deps);
}
export async function resolveSystemAgentVerifiedInferenceRoute(binding, deps = {}) {
    return (await resolveSystemAgentVerifiedInferenceStateInternal(binding, deps))?.route ?? null;
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
