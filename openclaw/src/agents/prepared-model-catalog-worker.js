/** Runs complete model-catalog discovery outside the Gateway event loop. */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { getConfigResolutionFacts, serializeConfigResolutionFacts, } from "../config/resolution-facts.js";
import { projectConfigOntoRuntimeSourceSnapshot } from "../config/runtime-source-projection.js";
import { resolveInstalledManifestRegistryIndexFingerprint } from "../plugins/manifest-registry-installed.js";
import { cloneAuthProfileStore } from "./auth-profiles/clone.js";
import { setPreparedModelFullCatalogAuth, } from "./prepared-model-runtime-auth.js";
import { PreparedModelRuntimePublicationSupersededError } from "./prepared-model-runtime.errors.js";
import { fingerprintPreparedRuntimeFacts } from "./prepared-model-runtime.facts.js";
import { markPreparedModelCatalogFull } from "./prepared-model-runtime.full-catalog.js";
// Cold source/plugin loading can take well over a minute. Three minutes preserves exact full-view
// discovery while bounding a wedged provider; expiry rejects and never returns partial results.
const PREPARED_MODEL_CATALOG_WORKER_TIMEOUT_MS = 180000;
const PREPARED_MODEL_CATALOG_WORKER_GENERATION_POLL_MS = 25;
function fingerprintPreparedModelCatalogPlugins(snapshot) {
    return fingerprintPreparedRuntimeFacts({
        config: snapshot.configFingerprint ?? null,
        index: resolveInstalledManifestRegistryIndexFingerprint(snapshot.index),
        pluginIds: snapshot.pluginIds ?? null,
        policy: snapshot.policyHash,
        workspaceDir: snapshot.workspaceDir ?? null,
    });
}
export function fingerprintPreparedModelCatalogGeneration(params) {
    return fingerprintPreparedRuntimeFacts({
        input: params.input,
        sourceConfigForSecrets: params.sourceConfigForSecrets,
        configResolutionFacts: params.configResolutionFacts,
        sourceConfigResolutionFacts: params.sourceConfigResolutionFacts,
        authStore: params.authStore,
        providerIds: params.providerIds,
        pluginFingerprint: fingerprintPreparedModelCatalogPlugins(params.pluginMetadataSnapshot),
    });
}
export function createPreparedModelCatalogWorkerInput(params) {
    const source = params.agentFacts.input;
    // Registries and closures stay process-local. The worker reconstructs them from this exact
    // lifecycle plan and receives only already-materialized auth facts.
    const input = {
        ...(source.agentId ? { agentId: source.agentId } : {}),
        agentDir: source.agentDir,
        ...(source.inheritedAuthDir ? { inheritedAuthDir: source.inheritedAuthDir } : {}),
        ...(source.workspaceDir ? { workspaceDir: source.workspaceDir } : {}),
        ...(source.readOnly ? { readOnly: true } : {}),
        skipCredentials: true,
        env: { ...params.agentFacts.env },
        ...(source.allowGatewaySubagentBinding ? { allowGatewaySubagentBinding: true } : {}),
        ...(source.runtimePluginSelections
            ? { runtimePluginSelections: source.runtimePluginSelections }
            : {}),
        config: source.config,
    };
    // Capture the authored pair now; structured cloning cannot carry process-local Ref provenance.
    const sourceConfigForSecrets = projectConfigOntoRuntimeSourceSnapshot(source.config);
    const configResolutionFacts = serializeConfigResolutionFacts(source.config);
    const sourceConfigResolutionFacts = getConfigResolutionFacts(source.config) === getConfigResolutionFacts(sourceConfigForSecrets)
        ? configResolutionFacts
        : serializeConfigResolutionFacts(sourceConfigForSecrets);
    const authStore = cloneAuthProfileStore(params.agentFacts.authStore);
    const providerIds = [...params.agentFacts.providerIds];
    const { normalizePluginId: _normalizePluginId, ...pluginMetadataSnapshot } = params.pluginMetadataSnapshot;
    return {
        kind: "catalog",
        generationFingerprint: fingerprintPreparedModelCatalogGeneration({
            input,
            sourceConfigForSecrets,
            configResolutionFacts,
            sourceConfigResolutionFacts,
            authStore,
            providerIds,
            pluginMetadataSnapshot: params.pluginMetadataSnapshot,
        }),
        input,
        sourceConfigForSecrets,
        configResolutionFacts,
        sourceConfigResolutionFacts,
        authStore,
        providerIds,
        pluginMetadataSnapshot,
    };
}
function resolvePreparedModelCatalogWorkerUrl(currentModuleUrl = import.meta.url) {
    const currentPath = fileURLToPath(currentModuleUrl);
    const normalized = currentPath.replaceAll(path.sep, "/");
    const distMarker = "/dist/";
    const distIndex = normalized.lastIndexOf(distMarker);
    if (distIndex >= 0) {
        const distRoot = currentPath.slice(0, distIndex + distMarker.length);
        return pathToFileURL(path.join(distRoot, "agents", "prepared-model-catalog.worker.js"));
    }
    const extension = path.extname(currentPath) || ".js";
    return new URL(`./prepared-model-catalog.worker${extension}`, currentModuleUrl);
}
export function createPreparedModelCatalogWorker(params) {
    const superseded = () => new PreparedModelRuntimePublicationSupersededError(`prepared model runtime catalog generation was superseded for ${params.input.input.agentDir}`);
    let worker;
    let generationPoll;
    let terminalError;
    let nextRequestId = 1;
    const pending = new Map();
    const rejectPending = (error) => {
        for (const request of pending.values()) {
            clearTimeout(request.timeout);
            request.reject(error);
        }
        pending.clear();
    };
    const stop = (error) => {
        terminalError ??= error;
        if (generationPoll) {
            clearInterval(generationPoll);
            generationPoll = undefined;
        }
        const active = worker;
        worker = undefined;
        active?.removeAllListeners();
        rejectPending(error);
        if (active) {
            void active.terminate();
        }
    };
    const ensureWorker = () => {
        if (terminalError) {
            throw terminalError;
        }
        if (!params.isCurrent()) {
            const error = superseded();
            stop(error);
            throw error;
        }
        if (worker) {
            return worker;
        }
        const workerUrl = resolvePreparedModelCatalogWorkerUrl();
        const active = new Worker(workerUrl, {
            workerData: params.input,
            ...(workerUrl.pathname.endsWith(".ts") ? { execArgv: ["--import", "tsx"] } : {}),
            // Establish state/config environment before worker module initialization reads process.env.
            env: { ...process.env, ...params.input.input.env },
        });
        active.unref();
        active.on("message", (message) => {
            const request = pending.get(message.requestId);
            if (!request) {
                return;
            }
            pending.delete(message.requestId);
            clearTimeout(request.timeout);
            if (!params.isCurrent()) {
                const error = superseded();
                request.reject(error);
                stop(error);
            }
            else if (message.status === "failed") {
                request.reject(new Error(message.error));
            }
            else if (message.generationFingerprint !== params.input.generationFingerprint) {
                const error = new Error("prepared model catalog worker returned a stale generation");
                request.reject(error);
                stop(error);
            }
            else {
                request.resolve(message);
            }
        });
        active.once("error", (error) => stop(error instanceof Error ? error : new Error(String(error))));
        active.once("exit", (code) => {
            if (worker === active) {
                stop(new Error(`prepared model catalog worker exited with code ${code} before its generation retired`));
            }
        });
        worker = active;
        generationPoll = setInterval(() => {
            if (!params.isCurrent()) {
                stop(superseded());
            }
        }, PREPARED_MODEL_CATALOG_WORKER_GENERATION_POLL_MS);
        generationPoll.unref();
        return active;
    };
    const request = (value) => {
        let active;
        try {
            active = ensureWorker();
        }
        catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        const requestId = nextRequestId++;
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                stop(new Error("prepared model catalog worker timed out"));
            }, PREPARED_MODEL_CATALOG_WORKER_TIMEOUT_MS);
            timeout.unref();
            pending.set(requestId, { timeout, resolve, reject });
            active.postMessage({ ...value, requestId }, []);
        }).then((message) => {
            if (!params.isCurrent()) {
                throw superseded();
            }
            return message;
        });
    };
    return {
        loadCatalog: async () => {
            const message = await request({ kind: "catalog" });
            if (message.kind !== "catalog") {
                throw new Error("prepared model catalog worker returned an auth refresh result");
            }
            const modelCatalog = markPreparedModelCatalogFull(message.snapshot);
            setPreparedModelFullCatalogAuth(modelCatalog, {
                authStore: message.authStore,
                authModes: message.authModes,
            });
            return modelCatalog;
        },
        loadAuth: async ({ providerIds, profileIds }) => {
            const normalizedProviderIds = [...new Set(providerIds)].toSorted((left, right) => left.localeCompare(right));
            const normalizedProfileIds = profileIds
                ? [...new Set(profileIds)].toSorted((left, right) => left.localeCompare(right))
                : undefined;
            const message = await request({
                kind: "auth-refresh",
                providerIds: normalizedProviderIds,
                ...(normalizedProfileIds ? { profileIds: normalizedProfileIds } : {}),
            });
            if (message.kind !== "auth-refresh") {
                throw new Error("prepared model auth refresh worker returned a catalog result");
            }
            return { authStore: message.authStore, authModes: message.authModes };
        },
    };
}
