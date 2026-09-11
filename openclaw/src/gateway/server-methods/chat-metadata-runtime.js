import { listAgentIds, resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { getPreparedRuntimeAuthProfileStoreSnapshot, getRuntimeAuthProfileStoreSnapshotRevision, } from "../../agents/auth-profiles.js";
import { getPublishedPreparedModelCatalogOwnerSnapshot, } from "../../agents/prepared-model-catalog.js";
import { getPreparedModelFullCatalogAuth, getPreparedModelRuntimeAuthMaterializations, } from "../../agents/prepared-model-runtime-auth.js";
import { resolveSwarmConfig } from "../../agents/subagents/swarm/swarm-config.js";
import { resolveRuntimeConfigCacheKey } from "../../config/runtime-snapshot.js";
import { resolveSessionAuthProfileOverrideSource } from "../../config/sessions/auth-profile-override-provenance.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { pruneMapToMaxSize } from "../../infra/map-size.js";
import { getActivePluginRegistryVersion } from "../../plugins/runtime.js";
import { normalizeAgentId } from "../../routing/session-key.js";
import { getSkillsSnapshotVersion } from "../../skills/runtime/refresh-state.js";
const CHAT_METADATA_CACHE_MAX_ENTRIES = 64;
function createMetadataReplacement() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    // Reads and lifecycle refreshes observe the original promise. This handler only prevents an
    // unobserved rejection when shutdown or reload failure occurs without a concurrent reader.
    void promise.catch(() => { });
    return { promise, reject, resolve };
}
export class ChatMetadataSnapshotUnavailableError extends Error {
    constructor(message = "prepared chat metadata snapshot is unavailable") {
        super(message);
        this.name = "ChatMetadataSnapshotUnavailableError";
    }
}
function captureGenerationFacts(deps) {
    const config = deps.getConfig();
    const agents = listAgentIds(config).map((rawAgentId) => {
        const agentId = normalizeAgentId(rawAgentId);
        // Metadata follows the published lifecycle owner while its replacement gate owns turnover;
        // display-only config publications must not make that still-current owner disappear.
        const owner = deps.getPreparedOwner({ agentId, config });
        if (!owner) {
            throw new ChatMetadataSnapshotUnavailableError(`prepared chat metadata owner is unavailable for agent "${agentId}"`);
        }
        const workspaceDir = owner.workspaceDir ?? resolveAgentWorkspaceDir(config, agentId);
        const fullModelCatalog = owner.readFullModelCatalog?.();
        const fullCatalogAuth = fullModelCatalog
            ? getPreparedModelFullCatalogAuth(fullModelCatalog)
            : undefined;
        if (fullModelCatalog && !fullCatalogAuth) {
            throw new Error("prepared full model catalog omitted its auth generation");
        }
        return {
            agentId,
            owner,
            authStore: fullCatalogAuth?.authStore ??
                deps.getPreparedAuthStore(owner.agentDir, owner.inheritedAuthDir) ?? {
                version: 1,
                profiles: {},
            },
            authModes: fullCatalogAuth?.authModes ?? owner.authModes,
            authStoreRevision: `${deps.getAuthStoreRevision(owner.agentDir)}:${deps.getAuthStoreRevision(owner.inheritedAuthDir)}`,
            modelCatalog: fullModelCatalog ?? owner.modelCatalog,
            skillsVersion: deps.getSkillsVersion(workspaceDir),
        };
    });
    return {
        config,
        configKey: resolveRuntimeConfigCacheKey(config),
        pluginRegistryVersion: deps.getPluginRegistryVersion(),
        agents,
    };
}
function generationFactsMatch(left, right) {
    if (left.configKey !== right.configKey ||
        left.pluginRegistryVersion !== right.pluginRegistryVersion ||
        left.agents.length !== right.agents.length) {
        return false;
    }
    return left.agents.every((agent, index) => {
        const candidate = right.agents[index];
        return (candidate?.agentId === agent.agentId &&
            candidate.owner === agent.owner &&
            candidate.authStoreRevision === agent.authStoreRevision &&
            candidate.modelCatalog === agent.modelCatalog &&
            candidate.skillsVersion === agent.skillsVersion);
    });
}
function resolveSessionProfiles(sessionEntry) {
    const profileId = sessionEntry?.authProfileOverride?.trim();
    if (!profileId) {
        return {};
    }
    const profileSource = resolveSessionAuthProfileOverrideSource(sessionEntry);
    return {
        preferredProfileId: profileId,
        ...(profileSource === "user" ? { lockedProfileId: profileId } : {}),
    };
}
function sessionProjectionKey(agentId, profiles) {
    return [
        normalizeAgentId(agentId),
        profiles.preferredProfileId ?? "",
        profiles.lockedProfileId ?? "",
    ].join("\0");
}
async function defaultBuildCommands(params) {
    const { buildCommandsListResult } = await import("./commands-list-result.js");
    return buildCommandsListResult({
        cfg: params.cfg,
        agentId: params.agentId,
        includeArgs: true,
        scope: "text",
    });
}
async function defaultBuildProjection(params) {
    const { prepareModelsListResult, createGatewayAgentModelCatalogProjector } = await import("./models-list-result.js");
    // Chat metadata must stay on process-published facts. Live discovery belongs to explicit
    // models.list control-plane reads so a slow provider cannot delay chat startup.
    const snapshot = params.facts.modelCatalog;
    const projector = createGatewayAgentModelCatalogProjector({
        cfg: params.facts.owner.config,
        agentId: params.facts.agentId,
        snapshot,
        metadataSnapshot: params.facts.owner.metadataSnapshot,
        preparedAuthStore: params.facts.authStore,
        // The owner records usable auth at discovery; metadata must share that exact generation fact.
        preparedRuntimeAuthModes: params.facts.authModes,
        preparedRuntimeAuthMaterializations: getPreparedModelRuntimeAuthMaterializations(params.facts.owner),
        ...(params.preferredProfileId ? { preferredProfileId: params.preferredProfileId } : {}),
        ...(params.lockedProfileId ? { lockedProfileId: params.lockedProfileId } : {}),
    });
    const [modelCatalog, readModels] = await Promise.all([
        projector.projectCatalog(),
        prepareModelsListResult({
            context: params.context,
            agentId: params.facts.agentId,
            params: { view: "configured" },
            preloadedCatalog: {
                agentId: params.facts.agentId,
                config: params.facts.owner.config,
                snapshot,
            },
            preloadedOnly: true,
            catalogProjector: projector,
        }),
    ]);
    return {
        read: () => ({ modelCatalog, models: readModels.read().models }),
        isCurrent: readModels.isCurrent,
    };
}
export function createGatewayChatMetadataRuntime(params) {
    const deps = {
        getConfig: params.getConfig,
        getContext: params.getContext,
        getPreparedOwner: getPublishedPreparedModelCatalogOwnerSnapshot,
        getPreparedAuthStore: getPreparedRuntimeAuthProfileStoreSnapshot,
        getAuthStoreRevision: getRuntimeAuthProfileStoreSnapshotRevision,
        getSkillsVersion: getSkillsSnapshotVersion,
        getPluginRegistryVersion: getActivePluginRegistryVersion,
        buildCommands: defaultBuildCommands,
        buildProjection: defaultBuildProjection,
        ...params.deps,
    };
    let current;
    let lastError;
    let replacement;
    let invalidationEpoch = 0;
    let refreshVersion = 0;
    let lastSettlement;
    let refreshTail = Promise.resolve();
    let pending;
    const projectAgent = async (generation, agent, sessionEntry) => {
        const profiles = resolveSessionProfiles(sessionEntry);
        const neutral = profiles.preferredProfileId === undefined && profiles.lockedProfileId === undefined;
        const projections = neutral
            ? generation.neutralProjectionByAgentId
            : generation.sessionProjectionByKey;
        const key = neutral ? agent.agentId : sessionProjectionKey(agent.agentId, profiles);
        const existing = projections.get(key);
        if (existing) {
            const prepared = existing.state === "ready" ? existing.projection : await existing.promise;
            if (prepared.isCurrent()) {
                return prepared;
            }
            if (projections.get(key) === existing) {
                projections.delete(key);
            }
            return projectAgent(generation, agent, sessionEntry);
        }
        const projection = deps
            .buildProjection({
            context: deps.getContext(),
            facts: agent,
            ...profiles,
        })
            .then((prepared) => {
            const preparedProjection = {
                isCurrent: prepared.isCurrent,
                read: () => {
                    const { modelCatalog, ...models } = prepared.read();
                    return {
                        modelCatalog,
                        metadata: {
                            ...models,
                            ...(agent.commands !== undefined ? { commands: agent.commands } : {}),
                            swarmEnabled: agent.swarmEnabled,
                        },
                    };
                },
            };
            // Only this pending entry may publish its settlement; eviction or invalidation
            // must not let an obsolete completion replace a newer profile projection.
            if (generation.epoch === invalidationEpoch && projections.get(key) === entry) {
                projections.set(key, { state: "ready", projection: preparedProjection });
            }
            return preparedProjection;
        })
            .catch((error) => {
            if (projections.get(key) === entry) {
                projections.delete(key);
            }
            throw error;
        });
        const entry = { state: "pending", promise: projection };
        projections.set(key, entry);
        if (!neutral) {
            // Neutral projections belong to the published generation. Only request-derived profile
            // variants are bounded; evicting neutral entries puts catalog work back on startup reads.
            pruneMapToMaxSize(projections, CHAT_METADATA_CACHE_MAX_ENTRIES);
        }
        return projection;
    };
    const buildGeneration = async (facts, epoch) => {
        const agents = await Promise.all(facts.agents.map(async (agent) => {
            let commands;
            try {
                commands = (await deps.buildCommands({ cfg: facts.config, agentId: agent.agentId }))
                    .commands;
            }
            catch (error) {
                params.log.warn(`chat metadata continuing without text commands for ${agent.agentId}: ${formatErrorMessage(error)}`);
            }
            return {
                ...agent,
                ...(commands !== undefined ? { commands } : {}),
                swarmEnabled: resolveSwarmConfig(facts.config, agent.agentId).enabled,
            };
        }));
        const generation = {
            epoch,
            facts,
            agentsById: new Map(agents.map((agent) => [agent.agentId, agent])),
            neutralProjectionByAgentId: new Map(),
            sessionProjectionByKey: new Map(),
        };
        if (epoch !== invalidationEpoch) {
            return undefined;
        }
        await Promise.all(agents.map((agent) => projectAgent(generation, agent)));
        return generation;
    };
    const runRefresh = async (version) => {
        await params.beforeRefresh?.();
        // Ownership can change during preparation; build completion checks it again after suspension.
        if (version !== refreshVersion) {
            return;
        }
        for (;;) {
            const epoch = invalidationEpoch;
            try {
                const facts = captureGenerationFacts(deps);
                if (current && generationFactsMatch(current.facts, facts)) {
                    return;
                }
                const generation = await buildGeneration(facts, epoch);
                if (version !== refreshVersion) {
                    return;
                }
                if (generation &&
                    epoch === invalidationEpoch &&
                    generationFactsMatch(facts, captureGenerationFacts(deps))) {
                    current = generation;
                    return;
                }
            }
            catch (error) {
                // A superseded build may fail after replacement starts; only its current epoch may fail readers.
                if (version !== refreshVersion) {
                    return;
                }
                if (epoch === invalidationEpoch) {
                    throw error;
                }
            }
        }
    };
    const refresh = () => {
        const trackRefresh = (promise, facts) => {
            refreshTail = promise;
            pending = { ...(facts ? { facts } : {}), promise };
            void promise.then(() => {
                if (pending?.promise !== promise) {
                    return;
                }
                pending = undefined;
                // One worker can absorb later invalidations and publish their generation. Settle the
                // replacement owned by what it actually committed, not by the epoch that scheduled it.
                if (current?.epoch !== invalidationEpoch) {
                    return;
                }
                lastError = undefined;
                const committedReplacement = replacement;
                replacement = undefined;
                committedReplacement?.resolve();
                if (lastSettlement !== current) {
                    lastSettlement = current;
                    params.onChanged?.();
                }
            }, (error) => {
                if (pending?.promise !== promise) {
                    return;
                }
                pending = undefined;
                fail(error);
            });
            return promise;
        };
        if (params.beforeRefresh) {
            if (pending) {
                return pending.promise;
            }
            const version = ++refreshVersion;
            const promise = refreshTail.catch(() => { }).then(() => runRefresh(version));
            return trackRefresh(promise);
        }
        let facts;
        try {
            facts = captureGenerationFacts(deps);
        }
        catch (error) {
            const refreshError = error instanceof Error ? error : new Error(formatErrorMessage(error));
            fail(refreshError);
            return Promise.reject(refreshError);
        }
        if (current && generationFactsMatch(current.facts, facts)) {
            return Promise.resolve();
        }
        if (pending?.facts && generationFactsMatch(pending.facts, facts)) {
            return pending.promise;
        }
        const version = ++refreshVersion;
        const promise = refreshTail.catch(() => { }).then(() => runRefresh(version));
        return trackRefresh(promise, facts);
    };
    const readCurrent = async (project) => {
        for (;;) {
            const replacementPromise = replacement?.promise;
            if (replacementPromise) {
                await replacementPromise;
                continue;
            }
            const refreshPromise = pending?.promise;
            if (refreshPromise) {
                await refreshPromise;
                continue;
            }
            let generation = current;
            // Unavailable means the prepared owner was missing, not that publication failed.
            // Retry capture so a later published owner is not hidden behind lastError.
            const retryUnavailableOwner = lastError instanceof ChatMetadataSnapshotUnavailableError;
            if (!generation && (params.refreshOnRead || retryUnavailableOwner)) {
                await refresh();
                generation = current;
            }
            if (!generation) {
                if (lastError) {
                    throw lastError;
                }
                throw new ChatMetadataSnapshotUnavailableError();
            }
            if (params.refreshOnRead) {
                let latest;
                try {
                    latest = captureGenerationFacts(deps);
                }
                catch {
                    await refresh();
                    generation = current;
                }
                if (latest && generation && !generationFactsMatch(generation.facts, latest)) {
                    await refresh();
                    generation = current;
                }
            }
            if (!generation) {
                throw new ChatMetadataSnapshotUnavailableError();
            }
            if (params.refreshOnRead) {
                const latest = captureGenerationFacts(deps);
                if (!generationFactsMatch(generation.facts, latest)) {
                    throw new ChatMetadataSnapshotUnavailableError("prepared chat metadata snapshot is stale while its replacement is publishing");
                }
            }
            try {
                const readProjection = await project(generation);
                // Lazy projections may outlive their generation. Never return an obsolete success after
                // invalidation; retry through the replacement gate so the caller sees one coherent epoch.
                if (current === generation &&
                    generation.epoch === invalidationEpoch &&
                    readProjection.isCurrent()) {
                    return readProjection.read();
                }
            }
            catch (error) {
                if (current === generation && generation.epoch === invalidationEpoch) {
                    throw error;
                }
            }
        }
    };
    const read = async (readParams) => await readCurrent(async (generation) => {
        const agentId = normalizeAgentId(readParams.agentId);
        const agent = generation.agentsById.get(agentId);
        if (!agent) {
            throw new ChatMetadataSnapshotUnavailableError(`prepared chat metadata is unavailable for agent "${agentId}"`);
        }
        const readProjection = await projectAgent(generation, agent, readParams.sessionEntry);
        return { read: () => readProjection.read().metadata, isCurrent: readProjection.isCurrent };
    });
    const readStartup = async (readParams) => {
        const assemble = (neutral, session) => ({
            metadata: session.metadata,
            sessionModelCatalog: session.modelCatalog,
            defaultModelCatalog: neutral.modelCatalog,
        });
        const projectStartup = async (generation) => {
            const agentId = normalizeAgentId(readParams.agentId);
            const agent = generation.agentsById.get(agentId);
            if (!agent) {
                throw new ChatMetadataSnapshotUnavailableError(`prepared chat startup projection is unavailable for agent "${agentId}"`);
            }
            const readNeutral = await projectAgent(generation, agent);
            const readSession = await projectAgent(generation, agent, readParams.sessionEntry);
            return {
                isCurrent: () => readNeutral.isCurrent() && readSession.isCurrent(),
                read: () => {
                    const neutral = readNeutral.read();
                    const session = readSession === readNeutral ? neutral : readSession.read();
                    return assemble(neutral, session);
                },
            };
        };
        const profiles = resolveSessionProfiles(readParams.sessionEntry);
        if (readParams.readPolicy !== "ready" && profiles.preferredProfileId) {
            return readCurrent(projectStartup);
        }
        const generation = current;
        // Optional reads consume only settled exact-profile facts. Never start preparation
        // or wait for a lifecycle replacement just to decorate an available transcript.
        if (!generation || replacement || pending || generation.epoch !== invalidationEpoch) {
            return undefined;
        }
        if (params.refreshOnRead) {
            try {
                if (!generationFactsMatch(generation.facts, captureGenerationFacts(deps))) {
                    return undefined;
                }
            }
            catch {
                return undefined;
            }
        }
        const agentId = normalizeAgentId(readParams.agentId);
        const neutral = generation.neutralProjectionByAgentId.get(agentId);
        const session = profiles.preferredProfileId
            ? generation.sessionProjectionByKey.get(sessionProjectionKey(agentId, profiles))
            : neutral;
        if (neutral?.state !== "ready" ||
            session?.state !== "ready" ||
            !neutral.projection.isCurrent() ||
            !session.projection.isCurrent()) {
            return undefined;
        }
        const neutralProjection = neutral.projection.read();
        const sessionProjection = session === neutral ? neutralProjection : session.projection.read();
        return assemble(neutralProjection, sessionProjection);
    };
    const invalidate = () => {
        invalidationEpoch += 1;
        current = undefined;
        lastError = undefined;
        replacement ??= createMetadataReplacement();
    };
    const fail = (error) => {
        const replacementError = error instanceof Error ? error : new Error(formatErrorMessage(error));
        refreshVersion += 1;
        pending = undefined;
        current = undefined;
        lastError = replacementError;
        const failedReplacement = replacement;
        replacement = undefined;
        failedReplacement?.reject(replacementError);
        // Unavailable reads may retry capture. Notify once for the failed epoch, not once per reader.
        // A later ready generation is a different settlement even without another invalidation.
        if (lastSettlement !== invalidationEpoch) {
            lastSettlement = invalidationEpoch;
            params.onChanged?.();
        }
    };
    return { fail, invalidate, read, readStartup, refresh };
}
