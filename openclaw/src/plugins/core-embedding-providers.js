import { openAICompatibleEmbeddingProviderAdapter } from "./openai-compatible-embedding-provider.js";
export const CORE_EMBEDDING_PROVIDERS = [
    {
        adapter: openAICompatibleEmbeddingProviderAdapter,
        ownerPluginId: "core",
    },
];
export function getCoreEmbeddingProvider(id) {
    return CORE_EMBEDDING_PROVIDERS.find((entry) => entry.adapter.id === id);
}
