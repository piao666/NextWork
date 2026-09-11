// Memory Host SDK module implements openclaw runtime auth behavior.
import { requireApiKey } from "../../../../src/agents/model-auth-runtime-shared.js";
// Lazy auth facade so memory host helpers avoid eager model-auth module loading.
export { requireApiKey };
/** Resolve a provider API key through the core model-auth runtime. */
export const resolveApiKeyForProvider = async (...args) => {
    const auth = await import("../../../../src/agents/model-auth.js");
    return auth.resolveApiKeyForProviderCore(...args);
};
