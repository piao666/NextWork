// Manual facade. Keep loader boundary explicit.
import { createConfiguredProviderLocalServiceAcquirer } from "../agents/provider-local-service.js";
import { getRuntimeConfig } from "../config/config.js";
import { createPluginStateKeyedStore } from "../plugin-state/plugin-state-store.js";
// Memory core bundled runtime helpers load the internal memory plugin through SDK facades.
import { loadBundledPluginPublicSurfaceModuleSyncCore } from "./facade-loader.js";
function loadApiFacadeModule() {
    const module = loadBundledPluginPublicSurfaceModuleSyncCore({
        dirName: "memory-core",
        artifactBasename: "api.js",
    });
    module.configureMemoryCoreDreamingState((options) => createPluginStateKeyedStore("memory-core", options));
    return module;
}
function loadRuntimeFacadeModule() {
    const module = loadBundledPluginPublicSurfaceModuleSyncCore({
        dirName: "memory-core",
        artifactBasename: "runtime-api.js",
    });
    module.configureMemoryCoreDreamingState((options) => createPluginStateKeyedStore("memory-core", options));
    return module;
}
/** Returns the memory-core-owned recovery message for an absent local provider plugin. */
export function getMissingLocalMemoryEmbeddingProviderMessage() {
    return loadApiFacadeModule().MISSING_LOCAL_MEMORY_EMBEDDING_PROVIDER_MESSAGE;
}
const acquireLocalService = createConfiguredProviderLocalServiceAcquirer(getRuntimeConfig);
/** Create a memory embedding provider with built-in fallback metadata. */
export const createEmbeddingProvider = ((options) => {
    const createOptions = {
        ...options,
        acquireLocalService,
    };
    return loadRuntimeFacadeModule().createEmbeddingProvider(createOptions);
});
/** Remove short-term recall candidates already grounded into durable memory. */
export const removeGroundedShortTermCandidates = ((...args) => loadRuntimeFacadeModule().removeGroundedShortTermCandidates(...args));
/** Load short-term dreaming stats for doctor/control status. */
export const loadShortTermPromotionDreamingStats = ((...args) => loadRuntimeFacadeModule().loadShortTermPromotionDreamingStats(...args));
/** Audit dreaming diary and session-corpus artifacts through the bundled runtime facade. */
export const auditDreamingArtifacts = ((...args) => loadRuntimeFacadeModule().auditDreamingArtifacts(...args));
/** Audit short-term promotion artifacts through the bundled runtime facade. */
export const auditShortTermPromotionArtifacts = ((...args) => loadRuntimeFacadeModule().auditShortTermPromotionArtifacts(...args));
/** Repair or archive problematic dreaming artifacts through the bundled runtime facade. */
export const repairDreamingArtifacts = ((...args) => loadRuntimeFacadeModule().repairDreamingArtifacts(...args));
/** Repair short-term promotion artifacts through the bundled runtime facade. */
export const repairShortTermPromotionArtifacts = ((...args) => loadRuntimeFacadeModule().repairShortTermPromotionArtifacts(...args));
/** Preview grounded REM markdown facts and candidates for selected input files. */
export const previewGroundedRemMarkdown = ((...args) => loadApiFacadeModule().previewGroundedRemMarkdown(...args));
/** Remove duplicate dreaming diary entries while preserving canonical records. */
export const dedupeDreamDiaryEntries = ((...args) => loadApiFacadeModule().dedupeDreamDiaryEntries(...args));
/** Write synthetic/backfill dreaming diary entries for harness or migration use. */
export const writeBackfillDiaryEntries = ((...args) => loadApiFacadeModule().writeBackfillDiaryEntries(...args));
/** Remove dreaming diary entries previously written by the backfill helper. */
export const removeBackfillDiaryEntries = ((...args) => loadApiFacadeModule().removeBackfillDiaryEntries(...args));
