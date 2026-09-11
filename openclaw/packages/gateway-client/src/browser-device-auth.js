import { buildGatewayConnectAuth, resolveGatewayConnectScopes, selectGatewayConnectAuth, } from "./connect-auth.js";
import { buildDeviceAuthPayloadV3 } from "./device-auth.js";
/** Browser-safe device pairing and issued-token lifecycle shared by first-party UI clients. */
export class GatewayBrowserDeviceAuthLifecycle {
    deps;
    constructor(deps) {
        this.deps = deps;
    }
    async buildPlan(params) {
        const identity = await this.deps.loadIdentity();
        const stored = identity
            ? await this.deps.tokenStore.load({
                clientId: params.client.id,
                deviceId: identity.deviceId,
                role: params.role,
            })
            : null;
        const storedValue = stored?.token;
        const selectedAuth = selectGatewayConnectAuth({
            token: params.token,
            bootstrapToken: params.bootstrapToken,
            password: params.password,
            storedToken: storedValue,
            storedScopes: stored?.scopes,
            pendingDeviceTokenRetry: params.pendingDeviceTokenRetry,
            trustedDeviceTokenRetry: params.trustedDeviceTokenRetry,
            preferBootstrapToken: params.preferBootstrapToken,
        });
        const { usingStoredDeviceToken } = selectedAuth;
        const scopes = resolveGatewayConnectScopes({
            requestedScopes: selectedAuth.authBootstrapToken
                ? params.bootstrapScopes
                    ? [...params.bootstrapScopes]
                    : undefined
                : undefined,
            usingStoredDeviceToken,
            storedScopes: selectedAuth.storedScopes,
            defaultScopes: params.defaultScopes,
        });
        if (!identity) {
            return {
                clientId: params.client.id,
                role: params.role,
                identity,
                selectedAuth,
                scopes,
                auth: buildGatewayConnectAuth(selectedAuth),
            };
        }
        // Undefined is reserved for an explicit no-challenge fallback; a received invalid challenge is null.
        const signedAtMs = params.challengeTs === undefined ? (this.deps.nowMs?.() ?? Date.now()) : params.challengeTs;
        if (typeof signedAtMs !== "number" || !Number.isSafeInteger(signedAtMs) || signedAtMs < 0) {
            throw new Error("gateway connect challenge timestamp invalid");
        }
        const nonce = params.nonce ?? "";
        const { authBootstrapToken: primary, signatureToken: signed } = selectedAuth;
        let token = null;
        if (primary) {
            token = primary;
        }
        else if (signed) {
            token = signed;
        }
        const payload = buildDeviceAuthPayloadV3({
            deviceId: identity.deviceId,
            clientId: params.client.id,
            clientMode: params.client.mode,
            role: params.role,
            scopes,
            signedAtMs,
            token,
            nonce,
            platform: params.client.platform,
            deviceFamily: params.client.deviceFamily,
        });
        return {
            clientId: params.client.id,
            role: params.role,
            identity,
            selectedAuth,
            scopes,
            auth: buildGatewayConnectAuth(selectedAuth),
            device: {
                id: identity.deviceId,
                publicKey: identity.publicKey,
                signature: await identity.sign(payload),
                signedAt: signedAtMs,
                nonce,
            },
        };
    }
    async acceptHello(hello, plan) {
        const token = hello.auth?.deviceToken?.trim();
        if (!token || !plan.identity) {
            return;
        }
        const role = hello.auth?.role ?? plan.role;
        const stored = await this.deps.tokenStore.load({
            clientId: plan.clientId,
            deviceId: plan.identity.deviceId,
            role,
        });
        await this.deps.tokenStore.store({
            clientId: plan.clientId,
            deviceId: plan.identity.deviceId,
            role,
            token,
            scopes: stored?.token === token ? stored.scopes : (hello.auth?.scopes ?? []),
        });
    }
    async clearStoredToken(plan) {
        if (!plan.identity) {
            return;
        }
        await this.deps.tokenStore.clear({
            clientId: plan.clientId,
            deviceId: plan.identity.deviceId,
            role: plan.role,
        });
    }
}
