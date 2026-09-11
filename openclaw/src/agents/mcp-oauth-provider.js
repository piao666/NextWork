/** MCP SDK OAuth provider backed by canonical OpenClaw state. */
import { randomUUID } from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { readMcpOAuthStore, updateMcpOAuthStore } from "./mcp-oauth-store.js";
const LEGACY_DEFAULT_REDIRECT_URL = "http://127.0.0.1:8989/oauth/callback";
function resolveTokenExpiresAt(tokens) {
    const expiresIn = tokens.expires_in;
    return typeof expiresIn === "number" && Number.isFinite(expiresIn)
        ? Date.now() + expiresIn * 1000
        : undefined;
}
function resolveOAuthRedirectUrl(config, store = {}) {
    return (normalizeOptionalString(config.redirectUrl) ??
        normalizeOptionalString(store.redirectUrl) ??
        LEGACY_DEFAULT_REDIRECT_URL);
}
function buildOAuthClientMetadata(config, store = {}) {
    const redirectUrl = resolveOAuthRedirectUrl(config, store);
    return {
        client_name: "OpenClaw MCP",
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(normalizeOptionalString(config.scope)
            ? { scope: normalizeOptionalString(config.scope) }
            : {}),
    };
}
export function bindMcpOAuthLeaseAssertion(lease) {
    return lease ? (database) => lease.assertOwnedInTransaction(database) : undefined;
}
/** Bind OAuth network work to the lease that fences its persisted side effects. */
export function withMcpOAuthLeaseSignal(fetchFn, leaseSignal) {
    const baseFetch = fetchFn ?? ((url, init) => fetch(url, init));
    return async (url, init) => {
        const requestSignal = init?.signal;
        const signal = requestSignal ? AbortSignal.any([requestSignal, leaseSignal]) : leaseSignal;
        return await baseFetch(url, { ...init, signal });
    };
}
function beginMcpOAuthAuthorization(store) {
    const next = { ...store };
    if (next.credentialState === "uninitialized") {
        delete next.credentialState;
    }
    return next;
}
/** Creates the MCP SDK OAuth provider backed by canonical shared SQLite state. */
export function createMcpOAuthClientProvider(params) {
    const config = params.config ?? {};
    const storeKey = params.identity.storeKey;
    const assertOwnedInTransaction = bindMcpOAuthLeaseAssertion(params.lease);
    const updateStore = (update) => updateMcpOAuthStore(storeKey, update, assertOwnedInTransaction);
    const assertAuthorizationRedirectAllowed = () => {
        if (params.allowAuthorizationRedirect !== true) {
            throw new Error(`MCP server "${params.identity.serverName}" requires OAuth authorization. Run openclaw mcp login ${params.identity.serverName}.`);
        }
    };
    return {
        get redirectUrl() {
            return resolveOAuthRedirectUrl(config, readMcpOAuthStore(storeKey));
        },
        clientMetadataUrl: normalizeOptionalString(config.clientMetadataUrl),
        get clientMetadata() {
            return buildOAuthClientMetadata(config, readMcpOAuthStore(storeKey));
        },
        state() {
            assertAuthorizationRedirectAllowed();
            // State validates one browser round trip. It is not reusable persisted state.
            return randomUUID();
        },
        clientInformation() {
            return readMcpOAuthStore(storeKey).clientInformation;
        },
        saveClientInformation(clientInformation) {
            updateStore((store) => ({ ...beginMcpOAuthAuthorization(store), clientInformation }));
        },
        tokens() {
            if (params.suppressStoredTokens) {
                return undefined;
            }
            const store = readMcpOAuthStore(storeKey);
            const discoveredAuthorizationServerUrl = store.discoveryState?.authorizationServerUrl;
            if (!store.tokens?.refresh_token || discoveredAuthorizationServerUrl === undefined) {
                return store.tokens;
            }
            return store.tokensAuthorizationServerUrl !== undefined &&
                discoveredAuthorizationServerUrl === store.tokensAuthorizationServerUrl
                ? store.tokens
                : undefined;
        },
        saveTokens(tokens) {
            updateStore((store) => {
                const next = { ...store, tokens };
                delete next.credentialState;
                delete next.pendingAuthorizationChallenge;
                const issuedBy = store.discoveryState?.authorizationServerUrl;
                if (issuedBy === undefined) {
                    delete next.tokensAuthorizationServerUrl;
                }
                else {
                    next.tokensAuthorizationServerUrl = issuedBy;
                }
                const tokenExpiresAt = resolveTokenExpiresAt(tokens);
                if (tokenExpiresAt === undefined) {
                    delete next.tokenExpiresAt;
                }
                else {
                    next.tokenExpiresAt = tokenExpiresAt;
                }
                return next;
            });
        },
        async redirectToAuthorization(authorizationUrl) {
            assertAuthorizationRedirectAllowed();
            updateStore((store) => ({
                ...beginMcpOAuthAuthorization(store),
                lastAuthorizationUrl: authorizationUrl.toString(),
                redirectUrl: resolveOAuthRedirectUrl(config, store),
            }));
        },
        saveCodeVerifier(codeVerifier) {
            assertAuthorizationRedirectAllowed();
            updateStore((store) => ({ ...beginMcpOAuthAuthorization(store), codeVerifier }));
        },
        codeVerifier() {
            const codeVerifier = readMcpOAuthStore(storeKey).codeVerifier;
            if (!codeVerifier) {
                throw new Error("Missing MCP OAuth code verifier. Run the login flow again.");
            }
            return codeVerifier;
        },
        invalidateCredentials(scope) {
            updateStore((store) => {
                const next = { ...store };
                if (scope === "all" || scope === "client") {
                    delete next.clientInformation;
                }
                if ((scope === "all" || scope === "tokens") && params.suppressStoredTokens !== true) {
                    delete next.tokens;
                    delete next.tokenExpiresAt;
                    delete next.tokensAuthorizationServerUrl;
                    next.credentialState = "cleared";
                }
                if (scope === "all" || scope === "verifier") {
                    delete next.codeVerifier;
                }
                if (scope === "all" || scope === "discovery") {
                    delete next.discoveryState;
                }
                return next;
            });
        },
        saveDiscoveryState(discoveryState) {
            updateStore((store) => ({ ...beginMcpOAuthAuthorization(store), discoveryState }));
        },
        discoveryState() {
            return readMcpOAuthStore(storeKey).discoveryState;
        },
    };
}
