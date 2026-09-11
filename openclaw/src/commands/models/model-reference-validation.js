import { buildModelCatalogMergeKey } from "@openclaw/model-catalog-core/model-catalog-refs";
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { planEffectiveModelCatalogRows } from "../../model-catalog/index.js";
import { loadManifestMetadataSnapshot } from "../../plugins/manifest-contract-eligibility.js";
import { resolveConfiguredEntries } from "./list.configured.js";
function createModelReferenceInspector(params) {
    const snapshot = params.metadataSnapshot ??
        loadManifestMetadataSnapshot({
            config: params.cfg,
            env: params.env ?? process.env,
            ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
        });
    const knownProviders = new Set([
        ...snapshot.owners.providers.keys(),
        ...snapshot.owners.modelCatalogProviders.keys(),
        ...snapshot.owners.cliBackends.keys(),
        ...Object.keys(params.cfg.models?.providers ?? {}),
    ]
        .map(normalizeProviderId)
        .filter(Boolean));
    const knownModels = new Set(planEffectiveModelCatalogRows({
        registry: snapshot.manifestRegistry,
        config: params.cfg,
    }).rows.map((row) => row.mergeKey));
    for (const [provider, providerConfig] of Object.entries(params.cfg.models?.providers ?? {})) {
        for (const model of providerConfig.models ?? []) {
            knownModels.add(buildModelCatalogMergeKey(provider, model.id));
        }
    }
    const inspect = (candidate) => {
        const provider = normalizeProviderId(candidate.provider);
        const model = candidate.model.trim();
        const ref = `${provider}/${model}`;
        if (!knownProviders.has(provider)) {
            return { ref, provider, model, status: "unknown-provider" };
        }
        const status = knownModels.has(buildModelCatalogMergeKey(provider, model))
            ? "known"
            : "unknown-model";
        return { ref, provider, model, status };
    };
    return { inspect, snapshot };
}
/** Classifies a resolved model ref without loading provider runtimes or making network calls. */
export function inspectModelReference(params) {
    return createModelReferenceInspector(params).inspect(params.ref);
}
/** Inspects every default/fallback/image/configured model entry for Doctor. */
export function inspectConfiguredModelReferences(params) {
    const { inspect, snapshot } = createModelReferenceInspector(params);
    // `inspect` returns a fresh object per call, so tagging it in place avoids a
    // per-entry spread copy without sharing state between entries.
    return resolveConfiguredEntries(params.cfg, snapshot).entries.map((entry) => Object.assign(inspect(entry.ref), {
        active: [...entry.tags].some((tag) => tag !== "configured"),
    }));
}
