import { normalizeMediaProviderId } from "../../packages/media-understanding-common/src/provider-id.js";
import { resolvePluginCapabilityProviders } from "../plugins/capability-provider-runtime.js";
import { resolveImageCapableConfigProviderIds } from "./config-provider-models.js";
import { describeImageWithModel, describeImagesWithModel } from "./image-runtime.js";
function mergeProviderIntoRegistry(registry, provider, registryKey = provider.id) {
    const normalizedKey = normalizeMediaProviderId(registryKey);
    const existing = registry.get(normalizedKey);
    const merged = existing
        ? {
            ...existing,
            ...provider,
            capabilities: provider.capabilities ?? existing.capabilities,
            defaultModels: provider.defaultModels ?? existing.defaultModels,
            autoPriority: provider.autoPriority ?? existing.autoPriority,
            nativeDocumentInputs: provider.nativeDocumentInputs ?? existing.nativeDocumentInputs,
            documentModels: provider.documentModels ?? existing.documentModels,
        }
        : provider;
    registry.set(normalizedKey, hydrateModelBackedMediaProvider(merged));
}
function hydrateModelBackedMediaProvider(provider) {
    // Manifest-only image providers can still route through the generic model
    // runtime when they declare image capability but no plugin hook.
    if (!provider.capabilities?.includes("image")) {
        return provider;
    }
    if (provider.describeImage && provider.describeImages) {
        return provider;
    }
    return {
        ...provider,
        describeImage: provider.describeImage ?? describeImageWithModel,
        describeImages: provider.describeImages ?? describeImagesWithModel,
    };
}
export { normalizeMediaProviderId } from "../../packages/media-understanding-common/src/provider-id.js";
/** Builds the media-understanding provider registry from plugin capabilities and config providers. */
export function buildMediaUnderstandingRegistry(overrides, cfg, preparedProviders) {
    const registry = new Map();
    const providers = preparedProviders ??
        resolvePluginCapabilityProviders({
            key: "mediaUnderstandingProviders",
            cfg,
        });
    for (const provider of providers) {
        mergeProviderIntoRegistry(registry, provider);
    }
    // Auto-register media-understanding for config providers with image-capable models (#51392)
    for (const normalizedKey of resolveImageCapableConfigProviderIds(cfg)) {
        if (!registry.has(normalizedKey)) {
            mergeProviderIntoRegistry(registry, {
                id: normalizedKey,
                capabilities: ["image"],
                describeImage: describeImageWithModel,
                describeImages: describeImagesWithModel,
            });
        }
    }
    if (overrides) {
        for (const [key, provider] of Object.entries(overrides)) {
            mergeProviderIntoRegistry(registry, provider, key);
        }
    }
    return registry;
}
/** Looks up a media-understanding provider using the same id normalization as registry builds. */
export function getMediaUnderstandingProvider(id, registry) {
    return registry.get(normalizeMediaProviderId(id));
}
