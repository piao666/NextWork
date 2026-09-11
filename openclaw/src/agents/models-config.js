/**
 * Ensures agent-local models.json and the SQLite-backed plugin model catalog
 * match runtime config, discovered providers, auth-profile state, and
 * generated catalog ownership.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { stableStringify } from "@openclaw/normalization-core";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { getRuntimeConfig, getRuntimeConfigSourceSnapshot, projectConfigOntoRuntimeSourceSnapshot, } from "../config/config.js";
import { createConfigRuntimeEnv } from "../config/env-vars.js";
import { hashRuntimeConfigValue } from "../config/runtime-snapshot.js";
import { privateFileStore } from "../infra/private-file-store.js";
import { resolveInstalledManifestRegistryIndexFingerprint } from "../plugins/manifest-registry-installed.js";
import { resolvePluginMetadataSnapshot, } from "../plugins/plugin-metadata-snapshot.js";
import { resolveAgentWorkspaceDir, resolveAmbientOwnerAgentId, resolveDefaultAgentDir, } from "./agent-scope.js";
import { resolveAuthProfileDatabasePath } from "./auth-profiles/sqlite.js";
import { MODELS_JSON_STATE, } from "./models-config-state.js";
import { planOpenClawModelsJson } from "./models-config.plan.js";
import { repairPluginModelCatalogTransportMetadata } from "./plugin-model-catalog-repair.js";
import { decodePluginModelCatalogRelativePathPluginId, isGeneratedPluginModelCatalog, loadPersistedPluginModelCatalogs, loadPersistedPluginModelCatalogsReadOnly, replacePersistedPluginModelCatalogs, resolvePluginModelCatalogOwnerPluginId, } from "./plugin-model-catalog.js";
function listPreparedPluginModelCatalogs(agentDir) {
    const { catalogs, warnings } = loadPersistedPluginModelCatalogs(agentDir);
    if (warnings.length > 0) {
        throw new Error(`Cannot safely prepare provider models until legacy catalog migration succeeds: ${warnings.join("; ")}. Run openclaw doctor --fix.`);
    }
    return catalogs;
}
async function readFileMtimeMs(pathname) {
    try {
        const stat = await fs.stat(pathname);
        return Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null;
    }
    catch {
        return null;
    }
}
async function buildModelsJsonFingerprint(context) {
    const authProfilesSqlitePath = resolveAuthProfileDatabasePath(context.agentDir);
    const authProfilesMtimeMs = await readFileMtimeMs(authProfilesSqlitePath);
    const authProfilesWalMtimeMs = await readFileMtimeMs(`${authProfilesSqlitePath}-wal`);
    const modelsFileMtimeMs = await readFileMtimeMs(path.join(context.agentDir, "models.json"));
    const pluginCatalogFingerprint = createHash("sha256")
        .update(stableStringify(listPreparedPluginModelCatalogs(context.agentDir)))
        .digest("base64url");
    const pluginMetadataSnapshotIndexFingerprint = context.pluginMetadataSnapshot
        ? resolveInstalledManifestRegistryIndexFingerprint(context.pluginMetadataSnapshot.index)
        : undefined;
    return stableStringify({
        config: context.cfg,
        discoveryAuthConfigHash: hashRuntimeConfigValue(context.discoveryAuthConfig),
        sourceConfigForSecrets: context.sourceConfigForSecrets,
        envShape: context.envFingerprint,
        authProfilesMtimeMs,
        authProfilesWalMtimeMs,
        modelsFileMtimeMs,
        pluginCatalogFingerprint,
        workspaceDir: context.workspaceDir,
        pluginMetadataSnapshotIndexFingerprint,
        pluginMetadataSnapshotPluginIds: context.pluginMetadataSnapshot?.pluginIds === undefined
            ? null
            : context.pluginMetadataSnapshot.pluginIds.toSorted(),
        providerDiscoveryProviderIds: context.providerDiscoveryProviderIds,
        providerDiscoveryTimeoutMs: context.providerDiscoveryTimeoutMs,
        providerDiscoveryEntriesOnly: context.providerDiscoveryEntriesOnly === true,
    });
}
function modelsJsonReadyCacheKey(targetPath, fingerprint) {
    return `${targetPath}\0${fingerprint}`;
}
async function readExistingModelsFile(pathname) {
    try {
        const raw = await privateFileStore(path.dirname(pathname)).readTextIfExists(path.basename(pathname));
        if (raw === null) {
            return {
                raw: "",
                parsed: null,
            };
        }
        return {
            raw,
            parsed: JSON.parse(raw),
        };
    }
    catch {
        return {
            raw: "",
            parsed: null,
        };
    }
}
/** Best-effort chmod for the user-visible generated models.json file. */
async function ensureModelsFileModeForModelsJson(pathname) {
    await fs.chmod(pathname, 0o600).catch(() => {
        // best-effort
    });
}
/** Atomic private-file-store write used by models.json generation. */
async function writeModelsFileAtomicForModelsJson(targetPath, contents) {
    await privateFileStore(path.dirname(targetPath)).writeText(path.basename(targetPath), contents);
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.modelsConfigTestApi")] = {
        ensureModelsFileModeForModelsJson,
        writeModelsFileAtomicForModelsJson,
    };
}
async function mergeGeneratedPluginCatalogProvidersIntoExistingParsed(params) {
    const root = isRecord(params.existingParsed) ? params.existingParsed : {};
    const providers = isRecord(root.providers) ? { ...root.providers } : {};
    let changed = false;
    const pluginCatalogs = params.pluginCatalogs ?? listPreparedPluginModelCatalogs(params.agentDir);
    for (const { pluginId: catalogPluginId, contents } of pluginCatalogs) {
        let catalog;
        try {
            catalog = JSON.parse(contents);
        }
        catch {
            continue;
        }
        if (!isGeneratedPluginModelCatalog(catalog) ||
            !isRecord(catalog) ||
            !isRecord(catalog.providers)) {
            continue;
        }
        for (const [providerId, provider] of Object.entries(catalog.providers)) {
            const currentOwnerPluginId = resolvePluginModelCatalogOwnerPluginId({
                providerId,
                pluginMetadataSnapshot: params.pluginMetadataSnapshot,
            });
            if (currentOwnerPluginId !== catalogPluginId) {
                continue;
            }
            providers[providerId] = provider;
            changed = true;
        }
    }
    if (!changed) {
        return params.existingParsed;
    }
    return { ...root, providers };
}
function materializePlannedPluginCatalogs(pluginCatalogWrites) {
    return Object.entries(pluginCatalogWrites)
        .map(([relativePath, contents]) => {
        const pluginId = decodePluginModelCatalogRelativePathPluginId(relativePath);
        if (!pluginId) {
            throw new Error(`Invalid generated plugin model catalog key: ${relativePath}`);
        }
        return {
            pluginId,
            contents: repairPluginModelCatalogTransportMetadata(contents).contents,
        };
    })
        .toSorted((left, right) => left.pluginId.localeCompare(right.pluginId));
}
function writePluginCatalogsForModelsJson(params) {
    if (!params.pluginCatalogWrites) {
        return false;
    }
    return replacePersistedPluginModelCatalogs({
        agentDir: params.agentDir,
        pluginCatalogWrites: params.pluginCatalogWrites,
    });
}
function resolveModelsConfigInput(config) {
    const runtimeSource = getRuntimeConfigSourceSnapshot();
    if (!config) {
        const loaded = getRuntimeConfig();
        return {
            config: runtimeSource ?? loaded,
            discoveryAuthConfig: loaded,
            sourceConfigForSecrets: runtimeSource ?? loaded,
        };
    }
    if (!runtimeSource) {
        return {
            config,
            discoveryAuthConfig: config,
            sourceConfigForSecrets: config,
        };
    }
    const projected = projectConfigOntoRuntimeSourceSnapshot(config);
    return {
        config: projected,
        discoveryAuthConfig: config,
        // If projection is skipped (for example incompatible top-level shape),
        // keep managed secret persistence anchored to the active source snapshot.
        sourceConfigForSecrets: projected === config ? runtimeSource : projected,
    };
}
function prepareModelsConfigContext(config, agentDirOverride, options = {}) {
    const resolved = resolveModelsConfigInput(config);
    const cfg = resolved.config;
    const agentDir = agentDirOverride?.trim() ? agentDirOverride.trim() : resolveDefaultAgentDir(cfg);
    const workspaceDir = options.workspaceDir ??
        (agentDirOverride?.trim()
            ? undefined
            : // Same ambient owner resolveDefaultAgentDir just used for agentDir; resolving it
                // on the deprecated chain here rejected explicit fleets owned by a system agent.
                resolveAgentWorkspaceDir(cfg, resolveAmbientOwnerAgentId(cfg)));
    const fingerprintEnv = createConfigRuntimeEnv(cfg, options.env ?? {});
    const env = options.env ? fingerprintEnv : createConfigRuntimeEnv(cfg);
    const providerScopedDiscovery = Boolean(options.providerDiscoveryProviderIds?.length);
    const pluginMetadataSnapshot = options.pluginMetadataSnapshot ??
        resolvePluginMetadataSnapshot({
            config: cfg,
            env,
            ...(workspaceDir ? { workspaceDir } : {}),
            ...(providerScopedDiscovery ? { preferPersisted: false } : {}),
        });
    return {
        cfg,
        discoveryAuthConfig: resolved.discoveryAuthConfig,
        sourceConfigForSecrets: resolved.sourceConfigForSecrets,
        agentDir,
        env,
        envFingerprint: options.env ? hashRuntimeConfigValue(fingerprintEnv) : fingerprintEnv,
        ...(workspaceDir ? { workspaceDir } : {}),
        ...(pluginMetadataSnapshot ? { pluginMetadataSnapshot } : {}),
        ...(options.preparedStaticProviderCatalog
            ? { preparedStaticProviderCatalog: options.preparedStaticProviderCatalog }
            : {}),
        ...(options.providerDiscoveryProviderIds
            ? { providerDiscoveryProviderIds: options.providerDiscoveryProviderIds }
            : {}),
        ...(options.providerDiscoveryTimeoutMs !== undefined
            ? { providerDiscoveryTimeoutMs: options.providerDiscoveryTimeoutMs }
            : {}),
        ...(options.providerDiscoveryEntriesOnly === true
            ? { providerDiscoveryEntriesOnly: true }
            : {}),
        ...(options.onProviderCatalogOutcome
            ? { onProviderCatalogOutcome: options.onProviderCatalogOutcome }
            : {}),
    };
}
async function withModelsJsonWriteLock(targetPath, run) {
    return await MODELS_JSON_STATE.writeQueue.enqueue(targetPath, run);
}
/** Ensures models.json and the agent SQLite catalog cache are current. */
async function prepareOpenClawModelsJsonSource(config, agentDirOverride, options = {}) {
    const context = prepareModelsConfigContext(config, agentDirOverride, options);
    const { agentDir, pluginMetadataSnapshot, workspaceDir } = context;
    const targetPath = path.join(agentDir, "models.json");
    const fingerprint = await buildModelsJsonFingerprint(context);
    const cacheKey = modelsJsonReadyCacheKey(targetPath, fingerprint);
    const cached = MODELS_JSON_STATE.readyCache.get(cacheKey);
    if (cached && !options.onProviderCatalogOutcome) {
        const settled = await cached;
        await ensureModelsFileModeForModelsJson(targetPath);
        return {
            ...settled.result,
            fingerprint: settled.fingerprint,
            ...(workspaceDir ? { workspaceDir } : {}),
        };
    }
    const pending = withModelsJsonWriteLock(targetPath, async () => {
        // Ensure config env vars (e.g. AWS_PROFILE, AWS_ACCESS_KEY_ID) are
        // are available to provider discovery without mutating process.env.
        const existingModelsFile = await readExistingModelsFile(targetPath);
        const existingParsedForMerge = await mergeGeneratedPluginCatalogProvidersIntoExistingParsed({
            agentDir,
            existingParsed: existingModelsFile.parsed,
            ...(pluginMetadataSnapshot ? { pluginMetadataSnapshot } : {}),
        });
        const plan = await planOpenClawModelsJson({
            context,
            existingRaw: existingModelsFile.raw,
            existingParsed: existingParsedForMerge,
        });
        if (plan.action === "skip") {
            const wrotePluginCatalog = writePluginCatalogsForModelsJson({
                agentDir,
                pluginCatalogWrites: plan.pluginCatalogWrites,
            });
            return { fingerprint, result: { agentDir, wrote: wrotePluginCatalog } };
        }
        if (plan.action === "noop") {
            const wrotePluginCatalog = writePluginCatalogsForModelsJson({
                agentDir,
                pluginCatalogWrites: plan.pluginCatalogWrites,
            });
            await ensureModelsFileModeForModelsJson(targetPath);
            return { fingerprint, result: { agentDir, wrote: wrotePluginCatalog } };
        }
        await fs.mkdir(agentDir, { recursive: true, mode: 0o700 });
        const existingRoot = existingModelsFile.raw;
        const wroteRoot = existingRoot !== plan.contents;
        if (wroteRoot) {
            await writeModelsFileAtomicForModelsJson(targetPath, plan.contents);
        }
        await ensureModelsFileModeForModelsJson(targetPath);
        const wrotePluginCatalog = writePluginCatalogsForModelsJson({
            agentDir,
            pluginCatalogWrites: plan.pluginCatalogWrites,
        });
        return { fingerprint, result: { agentDir, wrote: wroteRoot || wrotePluginCatalog } };
    });
    MODELS_JSON_STATE.readyCache.set(cacheKey, pending);
    try {
        const settled = await pending;
        const refreshedFingerprint = await buildModelsJsonFingerprint(context);
        const refreshedCacheKey = modelsJsonReadyCacheKey(targetPath, refreshedFingerprint);
        if (refreshedCacheKey !== cacheKey) {
            MODELS_JSON_STATE.readyCache.delete(cacheKey);
            MODELS_JSON_STATE.readyCache.set(refreshedCacheKey, Promise.resolve({ fingerprint: refreshedFingerprint, result: settled.result }));
        }
        return {
            ...settled.result,
            fingerprint: refreshedFingerprint,
            ...(workspaceDir ? { workspaceDir } : {}),
        };
    }
    catch (error) {
        if (MODELS_JSON_STATE.readyCache.get(cacheKey) === pending) {
            MODELS_JSON_STATE.readyCache.delete(cacheKey);
        }
        throw error;
    }
}
/**
 * Plans the complete root/plugin catalog generation without mutating agent-owned state.
 * Control-plane inventory reads use this when their lifecycle generation may be superseded.
 */
export async function planOpenClawModelsJsonSource(config, agentDirOverride, options = {}) {
    const context = prepareModelsConfigContext(config, agentDirOverride, options);
    const { agentDir, pluginMetadataSnapshot } = context;
    const existingModelsFile = await readExistingModelsFile(path.join(agentDir, "models.json"));
    const existingPluginCatalogs = loadPersistedPluginModelCatalogsReadOnly(agentDir);
    const existingParsedForMerge = await mergeGeneratedPluginCatalogProvidersIntoExistingParsed({
        agentDir,
        existingParsed: existingModelsFile.parsed,
        pluginCatalogs: existingPluginCatalogs,
        ...(pluginMetadataSnapshot ? { pluginMetadataSnapshot } : {}),
    });
    const plan = await planOpenClawModelsJson({
        context,
        ...(options.authStore ? { authStore: options.authStore } : {}),
        existingRaw: existingModelsFile.raw,
        existingParsed: existingParsedForMerge,
    });
    return {
        agentDir,
        modelsJsonContents: plan.action === "write" ? plan.contents : existingModelsFile.raw || null,
        // Planned writes share the writer's complete-replacement contract, including intentional
        // stale-catalog deletion. Only a non-authoritative plan omits this field.
        pluginCatalogs: plan.pluginCatalogWrites === undefined
            ? existingPluginCatalogs
            : materializePlannedPluginCatalogs(plan.pluginCatalogWrites),
    };
}
/** Ensures models.json and the agent SQLite catalog cache are current. */
export async function ensureOpenClawModelsJson(config, agentDirOverride, options = {}) {
    const prepared = await prepareOpenClawModelsJsonSource(config, agentDirOverride, options);
    return { agentDir: prepared.agentDir, wrote: prepared.wrote };
}
