// OpenClaw Gateway client facade.
// Injects OpenClaw host dependencies into the shared gateway-client package.
import { GatewayClient as BaseGatewayClient } from "../../packages/gateway-client/src/index.js";
import { clearDeviceAuthToken, clearOriginDeviceToken, loadDeviceAuthToken, loadDeviceAuthTokenReadOnly, loadOriginDeviceToken, loadOriginDeviceTokenReadOnly, storeDeviceAuthToken, storeOriginDeviceToken, } from "../infra/device-auth-store.js";
import { loadDeviceIdentityIfPresent, loadOrCreateDeviceIdentity, publicKeyRawBase64UrlFromPem, signDevicePayload, } from "../infra/device-identity.js";
import { ensureInheritedManagedProxyRoutingActive, registerManagedProxyGatewayLoopbackBypass, } from "../infra/net/proxy/proxy-lifecycle.js";
import { logDebug, logError } from "../logger.js";
import { redactToolPayloadText } from "../logging/redact.js";
import { registerSecretValueForRedaction } from "../logging/secret-redaction-registry.js";
import { VERSION } from "../version.js";
export { GatewayClientRequestError, isGatewayConnectAssemblyError, } from "../../packages/gateway-client/src/index.js";
function createOpenClawGatewayClientHostDeps(overrides, deviceAuthScope, suppressOriginDeviceAuth = false, sharedStateMode, preparedDeviceAuth) {
    const readOnly = sharedStateMode === "read-only";
    // Prepared auth is immutable request input. Any later durable mutation must
    // still match this token so a stale request cannot undo a concurrent rotation.
    const rotationFence = preparedDeviceAuth
        ? { expectedToken: preparedDeviceAuth.token }
        : undefined;
    const deviceAuthDeps = deviceAuthScope
        ? {
            loadDeviceAuthToken: (params) => suppressOriginDeviceAuth
                ? null
                : readOnly
                    ? loadOriginDeviceTokenReadOnly({ ...params, gatewayScope: deviceAuthScope })
                    : loadOriginDeviceToken({ ...params, gatewayScope: deviceAuthScope }),
            storeDeviceAuthToken: readOnly
                ? () => { }
                : (params) => storeOriginDeviceToken({
                    ...params,
                    gatewayScope: deviceAuthScope,
                    ...rotationFence,
                }),
            clearDeviceAuthToken: readOnly
                ? () => { }
                : (params) => clearOriginDeviceToken({
                    ...params,
                    gatewayScope: deviceAuthScope,
                    ...rotationFence,
                }),
        }
        : readOnly
            ? {
                loadDeviceAuthToken: loadDeviceAuthTokenReadOnly,
                storeDeviceAuthToken: () => { },
                clearDeviceAuthToken: () => { },
            }
            : {
                loadDeviceAuthToken,
                storeDeviceAuthToken: (params) => storeDeviceAuthToken({ ...params, ...rotationFence }),
                clearDeviceAuthToken: (params) => clearDeviceAuthToken({ ...params, ...rotationFence }),
            };
    const preparedDeviceAuthDeps = preparedDeviceAuth
        ? { ...deviceAuthDeps, loadDeviceAuthToken: () => preparedDeviceAuth }
        : deviceAuthDeps;
    return {
        // This wrapper is the only place the package reaches into OpenClaw runtime
        // state. Keep device identity, token storage, proxy, and redaction here.
        loadOrCreateDeviceIdentity,
        signDevicePayload,
        publicKeyRawBase64UrlFromPem,
        ...preparedDeviceAuthDeps,
        beforeConnect: ensureInheritedManagedProxyRoutingActive,
        registerGatewayLoopbackBypass: registerManagedProxyGatewayLoopbackBypass,
        logDebug,
        logError,
        redactForLog: redactToolPayloadText,
        ...overrides,
        ...(readOnly
            ? {
                // Read-only is an authoritative lifecycle policy: caller overrides
                // must not restore identity creation or token writes behind it.
                loadOrCreateDeviceIdentity: () => loadDeviceIdentityIfPresent() ?? undefined,
                ...preparedDeviceAuthDeps,
            }
            : {}),
    };
}
export class GatewayClient {
    #client;
    constructor(opts) {
        const { deviceAuthScope, preparedDeviceAuth, sharedStateMode, ...baseOptions } = opts;
        const suppressOriginDeviceAuth = Boolean(deviceAuthScope && (baseOptions.token?.trim() || baseOptions.password?.trim()));
        for (const value of Object.values(baseOptions.edgeAuthHeaders ?? {})) {
            registerSecretValueForRedaction(value);
        }
        this.#client = new BaseGatewayClient({
            ...baseOptions,
            clientVersion: baseOptions.clientVersion ?? VERSION,
            hostDeps: createOpenClawGatewayClientHostDeps(baseOptions.hostDeps, deviceAuthScope, suppressOriginDeviceAuth, sharedStateMode, preparedDeviceAuth),
        });
    }
    start() {
        this.#client.start();
    }
    stop() {
        this.#client.stop();
    }
    stopAndWait(opts) {
        return this.#client.stopAndWait(opts);
    }
    request(method, params, opts) {
        return this.#client.request(method, params, opts);
    }
    getConnectionMetadata() {
        return this.#client.getConnectionMetadata();
    }
    updateNodeManifest(manifest) {
        this.#client.updateNodeManifest(manifest);
    }
}
