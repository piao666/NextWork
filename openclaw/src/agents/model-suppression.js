/**
 * Built-in model suppression helpers.
 * Resolves prepared plugin manifest suppression rules so
 * built-in catalog entries can be hidden or blocked consistently.
 */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeLowercaseStringOrEmpty } from "../../packages/normalization-core/src/string-coerce.js";
import { buildManifestBuiltInModelSuppressionResolver } from "../plugins/manifest-model-suppression.js";
function resolveBuiltInModelSuppressionFromManifest(params) {
    const provider = normalizeProviderId(params.provider ?? "");
    const modelId = normalizeLowercaseStringOrEmpty(params.id);
    if (!provider || !modelId) {
        return undefined;
    }
    return buildManifestBuiltInModelSuppressionResolver({
        env: process.env,
        ...(params.config ? { config: params.config } : {}),
        ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
    })({
        provider,
        id: modelId,
        ...(params.baseUrl ? { baseUrl: params.baseUrl } : {}),
        ...(params.unconditionalOnly !== undefined
            ? { unconditionalOnly: params.unconditionalOnly }
            : {}),
    });
}
/** Return true when plugin manifest metadata suppresses a built-in model entry. */
export function shouldSuppressBuiltInModelCore(params) {
    return resolveBuiltInModelSuppressionFromManifest(params)?.suppress ?? false;
}
/**
 * Return true only for unconditional manifest suppressions.
 * Inline model entries may override conditional suppressions, but not absolute
 * provider capability blocks.
 */
export function shouldUnconditionallySuppress(params) {
    return (resolveBuiltInModelSuppressionFromManifest({ ...params, unconditionalOnly: true })?.suppress ??
        false);
}
/** Resolve the user-facing suppression error message for a built-in model. */
export function buildSuppressedBuiltInModelError(params) {
    return resolveBuiltInModelSuppressionFromManifest(params)?.errorMessage;
}
/** Build a reusable suppression predicate for repeated catalog filtering. */
export function buildShouldSuppressBuiltInModelCore(params) {
    const resolver = buildManifestBuiltInModelSuppressionResolver({
        env: process.env,
        ...(params.config ? { config: params.config } : {}),
        ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
    });
    return (input) => {
        const provider = normalizeProviderId(input.provider ?? "");
        const id = normalizeLowercaseStringOrEmpty(input.id);
        if (!provider || !id) {
            return false;
        }
        return (resolver({
            provider,
            id,
            ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        })?.suppress ?? false);
    };
}
