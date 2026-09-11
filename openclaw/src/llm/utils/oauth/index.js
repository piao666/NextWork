/**
 * OAuth credential management for AI providers.
 *
 * This module handles login, token refresh, and credential storage
 * for OAuth-based providers:
 * - Anthropic (Claude Pro/Max)
 * - provider plugins through their runtime auth hooks
 */
// Anthropic
// OpenAI Codex (ChatGPT OAuth)
// ============================================================================
// Built-in providers and instance-owned registries
// ============================================================================
import { anthropicOAuthProvider } from "./anthropic.js";
import { openaiCodexOAuthProvider } from "./openai-chatgpt.js";
export * from "./types.js";
const BUILT_IN_OAUTH_PROVIDERS = [
    anthropicOAuthProvider,
    openaiCodexOAuthProvider,
];
async function resolveOAuthApiKey(provider, credentials) {
    let creds = credentials[provider.id];
    if (!creds) {
        return null;
    }
    if (Date.now() >= creds.expires) {
        try {
            creds = await provider.refreshToken(creds);
        }
        catch (error) {
            throw new Error(`Failed to refresh OAuth token for ${provider.id}`, { cause: error });
        }
    }
    return { newCredentials: creds, apiKey: provider.getApiKey(creds) };
}
/** Mutable OAuth provider registrations owned by one auth/session runtime. */
export class OAuthProviderRegistry {
    providers = new Map();
    constructor() {
        this.reset();
    }
    get(id) {
        return this.providers.get(id);
    }
    register(provider) {
        this.providers.set(provider.id, provider);
    }
    reset() {
        this.providers.clear();
        for (const provider of BUILT_IN_OAUTH_PROVIDERS) {
            this.providers.set(provider.id, provider);
        }
    }
    getAll() {
        return Array.from(this.providers.values());
    }
    async getApiKey(providerId, credentials) {
        const provider = this.get(providerId);
        if (!provider) {
            throw new Error(`Unknown OAuth provider: ${providerId}`);
        }
        return resolveOAuthApiKey(provider, credentials);
    }
}
/**
 * Get a built-in OAuth provider by ID.
 */
function getOAuthProvider(id) {
    return BUILT_IN_OAUTH_PROVIDERS.find((provider) => provider.id === id);
}
/**
 * Get all built-in OAuth providers.
 */
export function getOAuthProviders() {
    return [...BUILT_IN_OAUTH_PROVIDERS];
}
// ============================================================================
// High-level built-in provider API
// ============================================================================
/**
 * Get API key for a provider from OAuth credentials.
 * Automatically refreshes expired tokens.
 *
 * @returns API key string and updated credentials, or null if no credentials
 * @throws Error if refresh fails
 */
export async function getOAuthApiKey(providerId, credentials) {
    const provider = getOAuthProvider(providerId);
    if (!provider) {
        throw new Error(`Unknown OAuth provider: ${providerId}`);
    }
    return resolveOAuthApiKey(provider, credentials);
}
