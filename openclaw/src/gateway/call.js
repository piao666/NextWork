// Gateway RPC call helper.
// Builds a GatewayClient, resolves auth/scopes, and performs one request.
import { randomUUID } from "node:crypto";
import { isLoopbackIpAddress } from "@openclaw/net-policy/ip";
import { redactSensitiveUrlLikeString } from "@openclaw/net-policy/redact-sensitive-url";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES, } from "../../packages/gateway-protocol/src/client-info.js";
import { ConnectErrorDetailCodes, readConnectErrorDetailCode, } from "../../packages/gateway-protocol/src/connect-error-details.js";
import { readMissingScopeErrorDetails } from "../../packages/gateway-protocol/src/gateway-error-details.js";
import { MIN_CLIENT_PROTOCOL_VERSION, PROTOCOL_VERSION, } from "../../packages/gateway-protocol/src/version.js";
import { readGatewayDispatchConfig, readGatewayDispatchConfigWithShellEnvFallback, } from "../config/gateway-dispatch-config.js";
import { resolveConfigPath as resolveConfigPathFromPaths, resolveGatewayPort as resolveGatewayPortFromPaths, resolveStateDir as resolveStateDirFromPaths, } from "../config/paths.js";
import { getRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import { createAbortError } from "../infra/abort-signal.js";
import { loadDeviceAuthToken, loadDeviceAuthTokenReadOnly, loadOriginDeviceToken, loadOriginDeviceTokenReadOnly, } from "../infra/device-auth-store.js";
import { loadDeviceIdentityIfPresent, loadOrCreateDeviceIdentity, } from "../infra/device-identity.js";
import { isVitestRuntimeEnv } from "../infra/env.js";
import { extractErrorCodeOrErrno } from "../infra/error-graph-internal.js";
import { loadGatewayTlsRuntime } from "../infra/tls/gateway.js";
import { roleScopesAllow } from "../shared/operator-scope-compat.js";
import { resolveSafeTimeoutDelayMs } from "../utils/timer-delay.js";
import { VERSION } from "../version.js";
import { resolveGatewayAuth } from "./auth-resolve.js";
import { ensureExplicitGatewayAuth, resolveGatewayClientBootstrap, resolveGatewayUrlOverride, } from "./client-bootstrap.js";
import { startGatewayClientWhenEventLoopReady } from "./client-start-readiness.js";
import { GatewayClient, isGatewayConnectAssemblyError, } from "./client.js";
import { buildGatewayConnectionDetailsWithResolvers, projectGatewayConnectionDetailsForDiagnostics, projectGatewayUrlForDiagnostics, } from "./connection-details.js";
import { isGatewaySecretRefUnavailableError, resolveExplicitGatewayAuth, trimToUndefined, } from "./credentials.js";
import { gatewayEdgeAuthValueForTarget, normalizeEdgeAuthHeadersConfig, resolveEdgeAuthHeaders, } from "./edge-auth.js";
import { canSkipGatewayConfigLoad, isExplicitGatewayConnection, } from "./explicit-connection-policy.js";
import { resolvePreauthHandshakeTimeoutMs } from "./handshake-timeouts.js";
import { CLI_DEFAULT_OPERATOR_SCOPES, ADMIN_SCOPE, WRITE_SCOPE, isGatewayMethodClassified, resolveLeastPrivilegeOperatorScopesForMethod, } from "./method-scopes.js";
import { resolveGatewayConnectionTlsFingerprint } from "./tls-fingerprint.js";
import { GatewayTransportError, isGatewayTransportError, } from "./transport-error.js";
export { GatewayTransportError, isGatewayTransportError, } from "./transport-error.js";
export class GatewayCredentialsRequiredError extends Error {
    method;
    configPath;
    constructor(params) {
        super([
            `gateway ${params.method} requires credentials before opening a websocket`,
            "Fix: configure gateway.auth token/password, pair this device, or pass --token/--password.",
            `Config: ${params.configPath}`,
        ].join("\n"));
        this.name = "GatewayCredentialsRequiredError";
        this.method = params.method;
        this.configPath = params.configPath;
    }
}
export { GatewayExplicitAuthRequiredError } from "./client-bootstrap.js";
export class GatewayStoredDeviceAuthUnavailableError extends Error {
    constructor(message) {
        super(message);
        this.name = "GatewayStoredDeviceAuthUnavailableError";
    }
}
export class GatewayLocalBackendSharedAuthUnavailableError extends Error {
    constructor(message) {
        super(message);
        this.name = "GatewayLocalBackendSharedAuthUnavailableError";
    }
}
function firstGatewayErrorLine(message) {
    return message.split("\n", 1)[0]?.trim() || message;
}
// Connection-establishment failures where "start the gateway" is the actionable
// next step; protocol/auth failures keep their own richer messages.
const GATEWAY_UNREACHABLE_SOCKET_CODES = new Set([
    "ECONNREFUSED",
    // RST during connect/handshake: the port is not serving a working gateway.
    "ECONNRESET",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENOTFOUND",
    "ETIMEDOUT",
]);
function isGatewayUnreachableSocketError(error) {
    const code = extractErrorCodeOrErrno(error);
    return code !== undefined && GATEWAY_UNREACHABLE_SOCKET_CODES.has(code);
}
export function formatGatewayTransportErrorJson(value) {
    if (!isGatewayTransportError(value)) {
        return null;
    }
    const connectionDetails = projectGatewayConnectionDetailsForDiagnostics(value.connectionDetails);
    return {
        ok: false,
        error: {
            type: "gateway_transport_error",
            kind: value.kind,
            // The message embeds the remote-controlled close reason, which can echo a
            // credential-bearing URL; redact both before they reach CLI JSON output.
            message: redactSensitiveUrlLikeString(firstGatewayErrorLine(value.message)),
            ...(value.code !== undefined ? { code: value.code } : {}),
            ...(value.reason !== undefined ? { reason: redactSensitiveUrlLikeString(value.reason) } : {}),
            ...(value.timeoutMs !== undefined ? { timeoutMs: value.timeoutMs } : {}),
        },
        gateway: {
            url: connectionDetails.url,
            urlSource: connectionDetails.urlSource,
            ...(connectionDetails.bindDetail ? { bindDetail: connectionDetails.bindDetail } : {}),
            ...(connectionDetails.remoteFallbackNote
                ? { remoteFallbackNote: connectionDetails.remoteFallbackNote }
                : {}),
        },
    };
}
export function formatGatewayClientRequestErrorJson(value) {
    if (!isGatewayClientRequestError(value)) {
        return null;
    }
    const requestError = value;
    return {
        ok: false,
        error: {
            type: "gateway_request_error",
            code: requestError.gatewayCode,
            message: requestError.message,
            ...(requestError.details !== undefined ? { details: requestError.details } : {}),
            retryable: requestError.retryable,
            ...(requestError.retryAfterMs !== undefined
                ? { retryAfterMs: requestError.retryAfterMs }
                : {}),
        },
    };
}
export function isGatewayClientRequestError(value) {
    if (!(value instanceof Error) || value.name !== "GatewayClientRequestError") {
        return false;
    }
    const requestError = value;
    if (typeof requestError.gatewayCode !== "string" ||
        requestError.gatewayCode.length === 0 ||
        requestError.message.length === 0 ||
        typeof requestError.retryable !== "boolean" ||
        (requestError.retryAfterMs !== undefined &&
            (typeof requestError.retryAfterMs !== "number" ||
                !Number.isInteger(requestError.retryAfterMs) ||
                requestError.retryAfterMs < 0))) {
        return false;
    }
    return true;
}
/** Preserve machine-readable output for auth failures raised before transport startup. */
export function formatGatewayAuthErrorJson(value) {
    if (!isGatewayCredentialsRequiredError(value) &&
        !isGatewayExplicitAuthRequiredError(value) &&
        !isGatewaySecretRefUnavailableError(value)) {
        return null;
    }
    return {
        ok: false,
        error: {
            type: "gateway_credentials_required",
            message: value.message,
        },
    };
}
export function isGatewayCredentialsRequiredError(value) {
    if (value instanceof GatewayCredentialsRequiredError) {
        return true;
    }
    if (!(value instanceof Error) || value.name !== "GatewayCredentialsRequiredError") {
        return false;
    }
    const candidate = value;
    return typeof candidate.method === "string" && typeof candidate.configPath === "string";
}
export function isGatewayExplicitAuthRequiredError(value) {
    return value instanceof Error && value.name === "GatewayExplicitAuthRequiredError";
}
// Gateway dispatch owns only connection, auth, TLS, and shell-env resolution.
// Loading the full runtime config here makes every RPC pay unrelated plugin/state startup costs.
const defaultGetRuntimeConfig = async () => getRuntimeConfigSnapshot() ?? (await readGatewayDispatchConfigWithShellEnvFallback());
async function stopGatewayClient(client) {
    try {
        await client.stopAndWait({ timeoutMs: 1000 });
    }
    catch {
        client.stop();
    }
}
function resolveGatewayClientDisplayName(opts) {
    if (opts.clientDisplayName) {
        return opts.clientDisplayName;
    }
    const clientName = opts.clientName ?? GATEWAY_CLIENT_NAMES.CLI;
    const mode = opts.mode ?? GATEWAY_CLIENT_MODES.CLI;
    if (mode !== GATEWAY_CLIENT_MODES.BACKEND && clientName !== GATEWAY_CLIENT_NAMES.GATEWAY_CLIENT) {
        return undefined;
    }
    const method = opts.method.trim();
    return method ? `gateway:${method}` : "gateway:request";
}
async function loadGatewayConfig() {
    return await defaultGetRuntimeConfig();
}
/**
 * Load config for a fully flag-addressed connection. Config only supplies
 * gateway.remote.edgeAuth here, so an unreadable or invalid config degrades to
 * empty rather than blocking a connection the flags already describe.
 */
async function loadGatewayConfigForExplicitConnection() {
    try {
        return await loadGatewayConfig();
    }
    catch {
        return {};
    }
}
function loadGatewayConfigForConnectionDetails() {
    return readGatewayDispatchConfig();
}
function resolveGatewayStateDir(env) {
    return resolveStateDirFromPaths(env);
}
function resolveGatewayConfigPath(env) {
    return resolveConfigPathFromPaths(env, resolveGatewayStateDir(env));
}
function resolveGatewayPortValue(config, env) {
    return resolveGatewayPortFromPaths(config, env);
}
export function buildGatewayConnectionDetails(options = {}) {
    return buildGatewayConnectionDetailsWithResolvers(options, {
        getRuntimeConfig: () => loadGatewayConfigForConnectionDetails(),
        resolveConfigPath: (env) => resolveGatewayConfigPath(env),
        resolveGatewayPort: (config, env) => resolveGatewayPortValue(config, env),
    });
}
function isLoopbackGatewayUrl(rawUrl) {
    try {
        const hostname = new URL(rawUrl).hostname.toLowerCase();
        const unbracketed = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
        return unbracketed === "localhost" || isLoopbackIpAddress(unbracketed);
    }
    catch {
        return false;
    }
}
function shouldOmitDeviceIdentityForGatewayCall(params) {
    const mode = params.opts.mode ?? GATEWAY_CLIENT_MODES.CLI;
    const clientName = params.opts.clientName ?? GATEWAY_CLIENT_NAMES.CLI;
    // Inactive ambient credentials must not turn an auth-none CLI call device-less.
    // Omit identity only when the Gateway will actually authenticate the supplied secret.
    const hasSharedSecretAuth = (params.authMode === "token" && Boolean(params.token)) ||
        (params.authMode === "password" && Boolean(params.password));
    const isLoopback = isLoopbackGatewayUrl(params.url);
    const isLocalBackendSharedAuth = mode === GATEWAY_CLIENT_MODES.BACKEND &&
        clientName === GATEWAY_CLIENT_NAMES.GATEWAY_CLIENT &&
        (hasSharedSecretAuth || params.allowAuthNone === true) &&
        isLoopback;
    const isLocalCliSharedAuth = mode === GATEWAY_CLIENT_MODES.CLI &&
        clientName === GATEWAY_CLIENT_NAMES.CLI &&
        hasSharedSecretAuth &&
        isLoopback;
    return isLocalBackendSharedAuth || isLocalCliSharedAuth;
}
export function resolveDeviceIdentityForGatewayCall(sharedStateMode) {
    try {
        return sharedStateMode === "read-only"
            ? loadDeviceIdentityIfPresent()
            : loadOrCreateDeviceIdentity();
    }
    catch {
        // Read-only or restricted environments should still be able to call the
        // gateway with token/password auth without crashing before the RPC.
        return null;
    }
}
function loadStoredOperatorDeviceAuthToken(deviceIdentity, deviceAuthScope, sharedStateMode) {
    if (!deviceIdentity) {
        return null;
    }
    try {
        if (deviceAuthScope) {
            const loadToken = sharedStateMode === "read-only" ? loadOriginDeviceTokenReadOnly : loadOriginDeviceToken;
            return loadToken({
                gatewayScope: deviceAuthScope,
                deviceId: deviceIdentity.deviceId,
                role: "operator",
                env: process.env,
            });
        }
        const loadToken = sharedStateMode === "read-only" ? loadDeviceAuthTokenReadOnly : loadDeviceAuthToken;
        return loadToken({
            deviceId: deviceIdentity.deviceId,
            role: "operator",
            env: process.env,
        });
    }
    catch {
        return null;
    }
}
function resolveGatewayCallAuth(config) {
    return resolveGatewayAuth({
        authConfig: config.gateway?.auth,
        env: process.env,
        tailscaleMode: config.gateway?.tailscale?.mode,
    });
}
function ensureGatewayCallCanAuthenticate(params) {
    const resolvedAuth = resolveGatewayCallAuth(params.context.config);
    const authMode = resolvedAuth.mode;
    if (authMode !== "token" && authMode !== "password") {
        return;
    }
    if (params.token || params.password || params.opts.approvalRuntimeToken) {
        return;
    }
    if (resolvedAuth.allowTailscale) {
        return;
    }
    const hasStoredAuth = params.storedAuth !== undefined
        ? Boolean(params.storedAuth?.token)
        : Boolean(loadStoredOperatorDeviceAuthToken(params.deviceIdentity, params.deviceAuthScope, params.opts.sharedStateMode)?.token);
    if (hasStoredAuth) {
        return;
    }
    throw new GatewayCredentialsRequiredError({
        method: params.opts.method,
        configPath: params.context.configPath,
    });
}
export { ensureExplicitGatewayAuth, resolveExplicitGatewayAuth };
function resolveGatewayCallTimeout(timeoutValue) {
    const hasEnvHandshakeTimeout = Boolean(process.env.OPENCLAW_HANDSHAKE_TIMEOUT_MS) ||
        Boolean(isVitestRuntimeEnv() && process.env.OPENCLAW_TEST_HANDSHAKE_TIMEOUT_MS);
    const resolvedHandshakeTimeoutMs = hasEnvHandshakeTimeout
        ? resolvePreauthHandshakeTimeoutMs()
        : undefined;
    const defaultTimeoutMs = typeof resolvedHandshakeTimeoutMs === "number" && resolvedHandshakeTimeoutMs > 10000
        ? resolvedHandshakeTimeoutMs
        : 10000;
    const explicitTimeoutMs = typeof timeoutValue === "number" && Number.isFinite(timeoutValue) ? timeoutValue : undefined;
    const startupTimeoutMs = explicitTimeoutMs ?? defaultTimeoutMs;
    const timeoutMs = timeoutValue === null ? null : (explicitTimeoutMs ?? defaultTimeoutMs);
    const safeTimerTimeoutMs = resolveSafeTimeoutDelayMs(timeoutMs ?? startupTimeoutMs);
    return { timeoutMs, startupTimeoutMs, safeTimerTimeoutMs };
}
async function resolveGatewayCallContext(opts) {
    const explicitAuth = resolveExplicitGatewayAuth({ token: opts.token, password: opts.password });
    const urlOverride = resolveGatewayUrlOverride({
        gatewayUrl: opts.url,
        env: process.env,
        ignoreEnvUrlOverride: opts.ignoreEnvUrlOverride,
        localPortOverride: opts.localPortOverride,
    }).url;
    const canSkipConfigLoad = canSkipGatewayConfigLoad({
        config: opts.config,
        urlOverride,
        explicitAuth,
    });
    const explicitConnection = isExplicitGatewayConnection({
        config: opts.config,
        urlOverride,
        explicitAuth,
    });
    const config = opts.config ??
        (canSkipConfigLoad
            ? {}
            : explicitConnection
                ? await loadGatewayConfigForExplicitConnection()
                : await loadGatewayConfig());
    const configPath = opts.configPath ?? resolveGatewayConfigPath(process.env);
    const isRemoteMode = opts.localPortOverride === undefined && config.gateway?.mode === "remote";
    return {
        config,
        configPath,
        isRemoteMode,
        explicitAuth,
    };
}
/** Whether the caller selected the configured local Gateway without a URL override. */
export async function isImplicitLocalGatewayTarget(opts) {
    const urlOverride = resolveGatewayUrlOverride({
        gatewayUrl: opts.url,
        env: process.env,
        ignoreEnvUrlOverride: opts.ignoreEnvUrlOverride,
        localPortOverride: opts.localPortOverride,
    });
    if (urlOverride.url) {
        return false;
    }
    const config = opts.config ?? (await loadGatewayConfig());
    return opts.localPortOverride !== undefined || config.gateway?.mode !== "remote";
}
function ensureRemoteModeUrlConfigured(params) {
    if (!params.context.isRemoteMode ||
        params.urlOverrideSource ||
        trimToUndefined(params.context.config.gateway?.remote?.url)) {
        return;
    }
    throw new Error([
        "gateway remote mode misconfigured: gateway.remote.url missing",
        `Config: ${params.context.configPath}`,
        "Fix: set gateway.remote.url, or set gateway.mode=local.",
    ].join("\n"));
}
export { resolveGatewayCredentialsWithSecretInputs } from "./credentials-secret-inputs.js";
function formatGatewayCloseError(code, reason, connectionDetails) {
    const reasonText = normalizeOptionalString(reason) || "no close reason";
    const hint = code === 1006 ? "abnormal closure (no close frame)" : code === 1000 ? "normal closure" : "";
    const suffix = hint ? ` ${hint}` : "";
    let message = `gateway closed (${code}${suffix}): ${reasonText}\n${connectionDetails.message}`;
    // Add troubleshooting hints for common issues
    if (code === 1006) {
        message +=
            "\n\nPossible causes:" +
                "\n- Connection dropped without a close frame (retry; check network and gateway load)" +
                "\n- Gateway not yet ready to accept connections (retry after a moment)" +
                "\n- TLS mismatch (connecting with ws:// to a wss:// gateway, or vice versa)" +
                "\n- Gateway process stopped or became unreachable (confirm it is still running)" +
                "\nRun `openclaw doctor` for diagnostics.";
    }
    return message;
}
function formatGatewayTimeoutError(timeoutMs, connectionDetails) {
    return `gateway timeout after ${timeoutMs}ms\n${connectionDetails.message}`;
}
/** Wrap raw socket-level connect failures (ECONNREFUSED etc.) into one actionable message. */
function createGatewayUnreachableTransportError(params) {
    const code = extractErrorCodeOrErrno(params.cause);
    return new GatewayTransportError({
        kind: "closed",
        reason: firstGatewayErrorLine(params.cause.message),
        connectionDetails: params.connectionDetails,
        message: [
            `Gateway not reachable at ${projectGatewayUrlForDiagnostics(params.connectionDetails.url)}${code ? ` (${code})` : ""}.`,
            "Start it with `openclaw gateway run` or check `openclaw gateway status`.",
            params.connectionDetails.message,
        ].join("\n"),
    });
}
function createGatewayCloseTransportError(params) {
    const reasonText = normalizeOptionalString(params.reason) || "no close reason";
    return new GatewayTransportError({
        kind: "closed",
        code: params.code,
        reason: reasonText,
        connectionDetails: params.connectionDetails,
        message: formatGatewayCloseError(params.code, params.reason, params.connectionDetails),
    });
}
function createGatewayTimeoutTransportError(params) {
    return new GatewayTransportError({
        kind: "timeout",
        timeoutMs: params.timeoutMs,
        connectionDetails: params.connectionDetails,
        message: formatGatewayTimeoutError(params.timeoutMs, params.connectionDetails),
    });
}
function createGatewayRequestAbortError(method) {
    return createAbortError(`gateway request aborted for ${method}`);
}
function ensureGatewaySupportsRequiredMethods(params) {
    const requiredMethods = Array.isArray(params.requiredMethods)
        ? params.requiredMethods.map((entry) => entry.trim()).filter((entry) => entry.length > 0)
        : [];
    if (requiredMethods.length === 0) {
        return;
    }
    const supportedMethods = new Set((Array.isArray(params.methods) ? params.methods : [])
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0));
    for (const method of requiredMethods) {
        if (supportedMethods.has(method)) {
            continue;
        }
        throw new Error([
            `active gateway does not support required method "${method}" for "${params.attemptedMethod}".`,
            "Update or restart the active gateway and try again.",
        ].join(" "));
    }
}
function ensureGatewaySupportsRequiredCapabilities(params) {
    const required = (params.requiredCapabilities ?? []).map((entry) => entry.trim()).filter(Boolean);
    if (required.length === 0) {
        return;
    }
    const supported = new Set((params.capabilities ?? []).map((entry) => entry.trim()).filter(Boolean));
    for (const capability of required) {
        if (!supported.has(capability)) {
            throw new Error(`active gateway does not support required capability "${capability}" for "${params.attemptedMethod}". Update or restart the active gateway and try again.`);
        }
    }
}
function isRequiredAgentRuntimeIdentityConnectError(err) {
    return err.message.includes("gateway rejected required agent runtime identity auth field; refusing to retry without it");
}
function isAllowlistedGatewayConnectRequestError(err) {
    if (err.name !== "GatewayClientRequestError") {
        return false;
    }
    return (readConnectErrorDetailCode(err.details) ===
        ConnectErrorDetailCodes.AUTH_RATE_LIMITED);
}
async function executeGatewayRequestWithScopes(params) {
    const { opts, scopes, url, token, password, edgeAuthHeaders, tlsFingerprint, timeoutMs, startupTimeoutMs, safeTimerTimeoutMs, deviceIdentity, deviceAuthScope, storedAuth, surfaceGatewayClientRequestErrors, } = params;
    return await new Promise((resolve, reject) => {
        if (opts.signal?.aborted) {
            reject(createGatewayRequestAbortError(opts.method));
            return;
        }
        let settled = false;
        let ignoreClose = false;
        let timer;
        const startAbort = new AbortController();
        let primaryRequestStarted = false;
        let suppressedPreHelloCleanCloses = 0;
        const cleanup = () => {
            startAbort.abort();
            if (abortHandler) {
                opts.signal?.removeEventListener("abort", abortHandler);
            }
            if (timer) {
                clearTimeout(timer);
            }
        };
        const stopClientThenSettle = (activeClient, err, value) => {
            const complete = () => {
                if (err) {
                    reject(err);
                }
                else {
                    resolve(value);
                }
            };
            if (!activeClient) {
                complete();
                return;
            }
            void stopGatewayClient(activeClient).finally(complete);
        };
        const stop = (err, value) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            stopClientThenSettle(client, err, value);
        };
        const abortHandler = () => {
            if (settled) {
                return;
            }
            ignoreClose = true;
            settled = true;
            cleanup();
            const err = createGatewayRequestAbortError(opts.method);
            const activeClient = client;
            const stopAfterAbortHook = () => stopClientThenSettle(activeClient, err);
            if (!activeClient || !opts.onSignalAbort || !primaryRequestStarted) {
                stopAfterAbortHook();
                return;
            }
            const request = activeClient.request.bind(activeClient);
            void Promise.resolve()
                .then(() => opts.onSignalAbort?.(request))
                .catch(() => { })
                .finally(stopAfterAbortHook);
        };
        opts.signal?.addEventListener("abort", abortHandler, { once: true });
        const client = new GatewayClient({
            url,
            token,
            password,
            edgeAuthHeaders,
            tlsFingerprint,
            preauthHandshakeTimeoutMs: opts.preauthHandshakeTimeoutMs,
            instanceId: opts.instanceId ?? randomUUID(),
            clientName: opts.clientName ?? GATEWAY_CLIENT_NAMES.CLI,
            clientDisplayName: resolveGatewayClientDisplayName(opts),
            clientVersion: opts.clientVersion ?? VERSION,
            platform: opts.platform,
            mode: opts.mode ?? GATEWAY_CLIENT_MODES.CLI,
            ...(opts.approvalRuntimeToken ? { approvalRuntimeToken: opts.approvalRuntimeToken } : {}),
            ...(opts.agentRuntimeIdentityToken
                ? { agentRuntimeIdentityToken: opts.agentRuntimeIdentityToken }
                : {}),
            role: "operator",
            ...(Array.isArray(scopes) ? { scopes } : {}),
            deviceIdentity,
            ...(deviceAuthScope ? { deviceAuthScope } : {}),
            ...(storedAuth ? { preparedDeviceAuth: storedAuth } : {}),
            ...(opts.sharedStateMode ? { sharedStateMode: opts.sharedStateMode } : {}),
            minProtocol: opts.minProtocol ?? MIN_CLIENT_PROTOCOL_VERSION,
            maxProtocol: opts.maxProtocol ?? PROTOCOL_VERSION,
            onHelloOk: (hello) => {
                if (timeoutMs === null && timer) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                try {
                    opts.onHelloOk?.(hello);
                }
                catch { }
                // An observer may cancel after inspecting hello, before any RPC is sent.
                if (settled) {
                    return;
                }
                void (async () => {
                    try {
                        ensureGatewaySupportsRequiredMethods({
                            requiredMethods: opts.requiredMethods,
                            methods: hello.features?.methods,
                            attemptedMethod: opts.method,
                        });
                        ensureGatewaySupportsRequiredCapabilities({
                            requiredCapabilities: opts.requiredCapabilities,
                            capabilities: hello.features?.capabilities,
                            attemptedMethod: opts.method,
                        });
                        const activeClient = client;
                        if (!activeClient) {
                            throw new Error("gateway client not initialized");
                        }
                        primaryRequestStarted = true;
                        const result = await activeClient.request(opts.method, opts.params, {
                            expectFinal: opts.expectFinal,
                            timeoutMs: opts.timeoutMs,
                            signal: opts.signal,
                            onAccepted: opts.onAccepted,
                        });
                        ignoreClose = true;
                        stop(undefined, result);
                    }
                    catch (err) {
                        ignoreClose = true;
                        stop(err);
                    }
                })();
            },
            onClose: (code, reason, info) => {
                if (settled || ignoreClose) {
                    return;
                }
                if (info?.connectError) {
                    ignoreClose = true;
                    // Raw socket failures (ECONNREFUSED and friends) otherwise reach the
                    // operator as a bare Node error with no next step.
                    stop(isGatewayUnreachableSocketError(info.connectError)
                        ? createGatewayUnreachableTransportError({
                            cause: info.connectError,
                            connectionDetails: params.connectionDetails,
                        })
                        : info.connectError);
                    return;
                }
                if (!primaryRequestStarted &&
                    info?.transientPreHelloCleanClose === true &&
                    suppressedPreHelloCleanCloses < 1) {
                    suppressedPreHelloCleanCloses += 1;
                    return;
                }
                ignoreClose = true;
                stop(createGatewayCloseTransportError({
                    code,
                    reason,
                    connectionDetails: params.connectionDetails,
                }));
            },
            onConnectError: (err) => {
                const gatewayClientRequestError = err.name === "GatewayClientRequestError";
                const isAgentRuntimeIdentityConnectError = Boolean(opts.agentRuntimeIdentityToken) &&
                    isRequiredAgentRuntimeIdentityConnectError(err);
                const shouldSurface = isGatewayConnectAssemblyError(err) ||
                    isAgentRuntimeIdentityConnectError ||
                    isAllowlistedGatewayConnectRequestError(err) ||
                    (surfaceGatewayClientRequestErrors && gatewayClientRequestError);
                if (settled || !shouldSurface) {
                    return;
                }
                ignoreClose = true;
                stop(err);
            },
        });
        const wrapperTimeoutMs = timeoutMs ?? startupTimeoutMs;
        timer = setTimeout(() => {
            ignoreClose = true;
            stop(createGatewayTimeoutTransportError({
                timeoutMs: wrapperTimeoutMs,
                connectionDetails: params.connectionDetails,
            }));
        }, safeTimerTimeoutMs);
        void startGatewayClientWhenEventLoopReady(client, {
            timeoutMs: safeTimerTimeoutMs,
            signal: startAbort.signal,
        })
            .then((readiness) => {
            if (settled || readiness.ready || readiness.aborted) {
                return;
            }
            ignoreClose = true;
            stop(createGatewayTimeoutTransportError({
                timeoutMs: startupTimeoutMs,
                connectionDetails: params.connectionDetails,
            }));
        })
            .catch((err) => {
            if (settled) {
                return;
            }
            ignoreClose = true;
            stop(err instanceof Error ? err : new Error(String(err)));
        });
    });
}
async function callGatewayWithScopes(opts, scopes) {
    const context = await resolveGatewayCallContext(opts);
    const { timeoutMs, startupTimeoutMs, safeTimerTimeoutMs } = resolveGatewayCallTimeout(opts.timeoutMs);
    const urlOverrideSource = resolveGatewayUrlOverride({
        gatewayUrl: opts.url,
        env: process.env,
        ignoreEnvUrlOverride: opts.ignoreEnvUrlOverride,
        localPortOverride: opts.localPortOverride,
    }).source;
    if (opts.requireLocalBackendSharedAuth && (urlOverrideSource || context.isRemoteMode)) {
        throw new GatewayLocalBackendSharedAuthUnavailableError("local backend shared auth is limited to the configured local gateway");
    }
    const requestedStoredDeviceAuth = opts.useStoredDeviceAuth === true;
    const hasExplicitAuth = Boolean(context.explicitAuth.token || context.explicitAuth.password);
    const useStoredDeviceAuth = requestedStoredDeviceAuth && !hasExplicitAuth;
    const bootstrap = await resolveGatewayClientBootstrap({
        config: context.config,
        gatewayUrl: opts.url,
        explicitAuth: context.explicitAuth,
        env: process.env,
        configPath: context.configPath,
        ignoreEnvUrlOverride: opts.localPortOverride !== undefined || opts.ignoreEnvUrlOverride === true,
        localPortOverride: opts.localPortOverride,
        explicitTlsFingerprint: opts.tlsFingerprint,
        skipImplicitAuth: useStoredDeviceAuth,
        ...(useStoredDeviceAuth
            ? {}
            : {
                overrideAuthErrorHint: "Fix: pass --token or --password with --url (or gatewayToken in tools).",
            }),
        buildConnectionDetails: buildGatewayConnectionDetails,
        resolveTlsFingerprint: async (params) => await resolveGatewayConnectionTlsFingerprint({
            ...params,
            loadGatewayTlsRuntime,
        }),
    });
    ensureRemoteModeUrlConfigured({
        context,
        urlOverrideSource: bootstrap.urlOverrideSource,
    });
    const connectionDetails = bootstrap.connectionDetails;
    const url = bootstrap.url;
    const deviceAuthScope = bootstrap.deviceAuthScope;
    const token = useStoredDeviceAuth ? undefined : bootstrap.auth.token;
    const password = useStoredDeviceAuth ? undefined : bootstrap.auth.password;
    const authMode = resolveGatewayCallAuth(context.config).mode;
    const allowAuthNone = opts.requireLocalBackendSharedAuth === true && authMode === "none";
    const omitDeviceIdentity = shouldOmitDeviceIdentityForGatewayCall({
        opts,
        url,
        authMode,
        token,
        password,
        allowAuthNone,
    });
    if (opts.requireLocalBackendSharedAuth && !omitDeviceIdentity) {
        throw new GatewayLocalBackendSharedAuthUnavailableError("local backend shared auth requires a loopback gateway with token/password credentials or auth mode none");
    }
    const deviceIdentity = opts.deviceIdentity === undefined
        ? omitDeviceIdentity
            ? null
            : resolveDeviceIdentityForGatewayCall(opts.sharedStateMode)
        : opts.deviceIdentity;
    let storedAuth;
    if (useStoredDeviceAuth) {
        storedAuth = loadStoredOperatorDeviceAuthToken(deviceIdentity, deviceAuthScope, opts.sharedStateMode);
        if (!storedAuth?.token && deviceAuthScope) {
            throw new GatewayStoredDeviceAuthUnavailableError([
                "No stored device auth for this gateway origin.",
                `Run \`openclaw tui --url ${deviceAuthScope}\` to send a pairing request, approve it in that gateway's Control UI (Settings -> Devices) or run \`openclaw devices approve --latest\` on the gateway host, then retry.`,
            ].join("\n"));
        }
    }
    const tlsFingerprint = bootstrap.tlsFingerprint;
    const edgeAuthConfig = normalizeEdgeAuthHeadersConfig(gatewayEdgeAuthValueForTarget({ config: context.config, targetUrl: url }));
    const edgeAuthHeaders = await resolveEdgeAuthHeaders({
        config: context.config,
        value: edgeAuthConfig,
        targetUrl: url,
        env: process.env,
    });
    if (useStoredDeviceAuth) {
        if (!storedAuth?.token) {
            throw new GatewayCredentialsRequiredError({
                method: opts.method,
                configPath: context.configPath,
            });
        }
        if (Array.isArray(opts.requiredStoredDeviceAuthScopes) &&
            !roleScopesAllow({
                role: "operator",
                requestedScopes: opts.requiredStoredDeviceAuthScopes,
                allowedScopes: storedAuth.scopes,
            })) {
            throw new GatewayStoredDeviceAuthUnavailableError("stored device auth does not grant the required operator scopes");
        }
    }
    ensureGatewayCallCanAuthenticate({
        opts,
        context,
        token,
        password,
        deviceIdentity,
        deviceAuthScope,
        storedAuth,
    });
    const effectiveScopes = requestedStoredDeviceAuth && hasExplicitAuth && opts.requiredStoredDeviceAuthScopes
        ? opts.requiredStoredDeviceAuthScopes
        : useStoredDeviceAuth
            ? undefined
            : scopes;
    return await executeGatewayRequestWithScopes({
        opts,
        scopes: effectiveScopes,
        url,
        token,
        password,
        edgeAuthHeaders,
        tlsFingerprint,
        timeoutMs,
        startupTimeoutMs,
        safeTimerTimeoutMs,
        connectionDetails,
        deviceIdentity,
        deviceAuthScope,
        ...(storedAuth ? { storedAuth } : {}),
        surfaceGatewayClientRequestErrors: useStoredDeviceAuth ||
            opts.requireLocalBackendSharedAuth === true ||
            Boolean(opts.agentRuntimeIdentityToken),
    });
}
export async function buildGatewayProbeConnectionDetails(opts = {}) {
    const callOpts = {
        ...opts,
        method: "status",
    };
    const context = await resolveGatewayCallContext(callOpts);
    const bootstrap = await resolveGatewayClientBootstrap({
        config: context.config,
        gatewayUrl: opts.url,
        explicitAuth: context.explicitAuth,
        env: process.env,
        configPath: context.configPath,
        ignoreEnvUrlOverride: opts.localPortOverride !== undefined || opts.ignoreEnvUrlOverride === true,
        localPortOverride: opts.localPortOverride,
        explicitTlsFingerprint: opts.tlsFingerprint,
        skipImplicitAuth: true,
        buildConnectionDetails: buildGatewayConnectionDetails,
        resolveTlsFingerprint: async (params) => await resolveGatewayConnectionTlsFingerprint({
            ...params,
            loadGatewayTlsRuntime,
        }),
    });
    ensureRemoteModeUrlConfigured({
        context,
        urlOverrideSource: bootstrap.urlOverrideSource,
    });
    return {
        ...bootstrap.connectionDetails,
        ...(bootstrap.tlsFingerprint ? { tlsFingerprint: bootstrap.tlsFingerprint } : {}),
    };
}
function shouldEscalateSessionCreateCwdScope(params) {
    if (params.opts.method !== "sessions.create" ||
        !isRecord(params.opts.params) ||
        !normalizeOptionalString(params.opts.params.cwd) ||
        params.scopes.length !== 1 ||
        params.scopes[0] !== WRITE_SCOPE) {
        return false;
    }
    const errorRecord = isRecord(params.error) ? params.error : undefined;
    const missingScope = readMissingScopeErrorDetails(errorRecord?.details);
    return (missingScope?.missingScope === ADMIN_SCOPE && missingScope.requiredScopes.includes(ADMIN_SCOPE));
}
async function callGatewayWithScopeEscalation(opts, scopes) {
    try {
        return await callGatewayWithScopes(opts, scopes);
    }
    catch (error) {
        // sessions.create checks filesystem-backed cwd containment before mutation.
        // Retry only that structured, pre-mutation escalation on an admin connection.
        if (!shouldEscalateSessionCreateCwdScope({ opts, scopes, error })) {
            throw error;
        }
        return await callGatewayWithScopes(opts, [ADMIN_SCOPE]);
    }
}
export async function callGatewayCli(opts) {
    if (Array.isArray(opts.scopes)) {
        return await callGatewayWithScopes(opts, opts.scopes);
    }
    const scopes = isGatewayMethodClassified(opts.method)
        ? resolveLeastPrivilegeOperatorScopesForMethod(opts.method, opts.params)
        : CLI_DEFAULT_OPERATOR_SCOPES;
    return await callGatewayWithScopeEscalation(opts, scopes);
}
export async function callGatewayLeastPrivilege(opts) {
    const scopes = resolveLeastPrivilegeOperatorScopesForMethod(opts.method, opts.params);
    return await callGatewayWithScopeEscalation(opts, scopes);
}
export async function callGateway(opts) {
    const callerMode = opts.mode ?? GATEWAY_CLIENT_MODES.BACKEND;
    const callerName = opts.clientName ?? GATEWAY_CLIENT_NAMES.GATEWAY_CLIENT;
    if (callerMode === GATEWAY_CLIENT_MODES.CLI || callerName === GATEWAY_CLIENT_NAMES.CLI) {
        return await callGatewayCli(opts);
    }
    if (Array.isArray(opts.scopes)) {
        return await callGatewayWithScopes({
            ...opts,
            mode: callerMode,
            clientName: callerName,
        }, opts.scopes);
    }
    return await callGatewayLeastPrivilege({
        ...opts,
        mode: callerMode,
        clientName: callerName,
    });
}
export function randomIdempotencyKey() {
    return randomUUID();
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
