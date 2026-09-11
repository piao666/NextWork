// Memory Host SDK module implements embeddings remote provider behavior.
import { resolveEmbeddingEndpointUrl, resolveRemoteEmbeddingBearerClient, } from "./embeddings-remote-client.js";
import { fetchRemoteEmbeddingVectors } from "./embeddings-remote-fetch.js";
/** Create an EmbeddingProvider backed by a remote embeddings endpoint. */
export function createRemoteEmbeddingProvider(params) {
    const { client } = params;
    const url = resolveEmbeddingEndpointUrl(client.baseUrl, "embeddings");
    const embedMany = async (input, signal) => {
        if (input.length === 0) {
            return [];
        }
        return await fetchRemoteEmbeddingVectors({
            url,
            headers: client.headers,
            ssrfPolicy: client.ssrfPolicy,
            fetchImpl: client.fetchImpl,
            signal,
            body: { model: client.model, input },
            errorPrefix: params.errorPrefix,
        });
    };
    return {
        id: params.id,
        model: client.model,
        ...(typeof params.maxInputTokens === "number" ? { maxInputTokens: params.maxInputTokens } : {}),
        embed: async (input, options) => {
            const text = typeof input === "string" ? input : input.text;
            const [vec] = await embedMany([text], options?.signal);
            return vec ?? [];
        },
        embedBatch: async (inputs, options) => {
            const texts = inputs.map((input) => (typeof input === "string" ? input : input.text));
            if (options?.inputType === "query" && params.batchQueryInputs !== true) {
                return await Promise.all(texts.map(async (text) => (await embedMany([text], options.signal))[0] ?? []));
            }
            return await embedMany(texts, options?.signal);
        },
    };
}
/** Resolve a normalized remote embedding client from provider config and model options. */
export async function resolveRemoteEmbeddingClient(params) {
    const { baseUrl, headers, ssrfPolicy } = await resolveRemoteEmbeddingBearerClient({
        provider: params.provider,
        options: params.options,
        defaultBaseUrl: params.defaultBaseUrl,
    });
    const model = params.normalizeModel(params.options.model);
    return { baseUrl, headers, ssrfPolicy, model };
}
