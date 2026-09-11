// Bridges TUI chat requests to gateway session APIs.
import { randomUUID } from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { gatewayOriginScope } from "../../packages/gateway-client/src/gateway-origin-scope.js";
import { GATEWAY_CLIENT_CAPS, GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES, } from "../../packages/gateway-protocol/src/client-info.js";
import { ConnectErrorDetailCodes, readConnectErrorDetailCode, } from "../../packages/gateway-protocol/src/connect-error-details.js";
import { GATEWAY_SERVER_CAPS, MIN_CLIENT_PROTOCOL_VERSION, PROTOCOL_VERSION, } from "../../packages/gateway-protocol/src/index.js";
import { isRetryableGatewayStartupUnavailableError } from "../../packages/gateway-protocol/src/startup-unavailable.js";
import { getRuntimeConfig } from "../config/config.js";
import { assertExplicitGatewayAuthModeWhenBothConfigured } from "../gateway/auth-mode-policy.js";
import { buildGatewayConnectionDetails } from "../gateway/call.js";
import { resolveGatewayClientBootstrap, resolveGatewayUrlOverride, } from "../gateway/client-bootstrap.js";
import { startGatewayClientWhenEventLoopReady } from "../gateway/client-start-readiness.js";
import { GatewayClient, GatewayClientRequestError } from "../gateway/client.js";
import { resolveExplicitGatewayAuth } from "../gateway/credentials.js";
import { gatewayEdgeAuthValueForTarget, normalizeEdgeAuthHeadersConfig, resolveEdgeAuthHeaders, } from "../gateway/edge-auth.js";
import { loadOriginDeviceToken } from "../infra/device-auth-store.js";
import { loadDeviceIdentityIfPresent } from "../infra/device-identity.js";
import { formatErrorMessage } from "../infra/errors.js";
import { readActiveGatewayLockPort } from "../infra/gateway-lock.js";
import { roleScopesAllow } from "../shared/operator-scope-compat.js";
import { sleep } from "../utils/sleep.js";
import { VERSION } from "../version.js";
const STARTUP_CHAT_HISTORY_RETRY_TIMEOUT_MS = 60000;
const STARTUP_CHAT_HISTORY_DEFAULT_RETRY_MS = 500;
const STARTUP_CHAT_HISTORY_MAX_RETRY_MS = 5000;
function throwGatewayAuthResolutionError(reason) {
    throw new Error([
        reason,
        "Fix: set OPENCLAW_GATEWAY_TOKEN/OPENCLAW_GATEWAY_PASSWORD, pass --token/--password,",
        "or resolve the configured secret provider for this credential.",
    ].join("\n"));
}
function isRetryableStartupUnavailable(err, method) {
    if (!(err instanceof GatewayClientRequestError)) {
        return false;
    }
    if (err.gatewayCode !== "UNAVAILABLE" || !err.retryable) {
        return false;
    }
    const details = err.details;
    if (!details || typeof details !== "object") {
        return true;
    }
    const detailMethod = details.method;
    return typeof detailMethod !== "string" || detailMethod === method;
}
function resolveStartupRetryDelayMs(err) {
    const retryAfterMs = typeof err.retryAfterMs === "number" ? err.retryAfterMs : STARTUP_CHAT_HISTORY_DEFAULT_RETRY_MS;
    return Math.min(Math.max(retryAfterMs, 100), STARTUP_CHAT_HISTORY_MAX_RETRY_MS);
}
function hasStoredOriginDeviceAuth(deviceAuthScope) {
    try {
        const identity = loadDeviceIdentityIfPresent();
        return Boolean(identity &&
            loadOriginDeviceToken({
                gatewayScope: deviceAuthScope,
                deviceId: identity.deviceId,
                role: "operator",
            })?.token);
    }
    catch {
        return false;
    }
}
function isLegacyPreserveSideRunsError(err) {
    if (!(err instanceof GatewayClientRequestError) || err.gatewayCode !== "INVALID_REQUEST") {
        return false;
    }
    const message = err.message.toLowerCase();
    return message.includes("invalid chat.abort params") && message.includes("preservesideruns");
}
function isLegacySucceedsParentError(err) {
    if (!(err instanceof GatewayClientRequestError) || err.gatewayCode !== "INVALID_REQUEST") {
        return false;
    }
    const message = err.message.toLowerCase();
    return message.includes("invalid sessions.create params") && message.includes("succeedsparent");
}
export class GatewayChatClient {
    client;
    historyLifetime = new AbortController();
    readyPromise;
    resolveReady;
    pendingConnectError;
    connection;
    hello;
    onEvent;
    onConnected;
    onConnectError;
    onDisconnected;
    onGap;
    constructor(connection) {
        this.connection = connection;
        this.readyPromise = new Promise((resolve) => {
            this.resolveReady = resolve;
        });
        this.client = new GatewayClient({
            url: connection.url,
            ...(connection.deviceAuthScope ? { deviceAuthScope: connection.deviceAuthScope } : {}),
            token: connection.token,
            password: connection.password,
            edgeAuthHeaders: connection.edgeAuthHeaders,
            tlsFingerprint: connection.tlsFingerprint,
            preauthHandshakeTimeoutMs: connection.preauthHandshakeTimeoutMs,
            clientName: GATEWAY_CLIENT_NAMES.TUI,
            clientDisplayName: "openclaw-tui",
            clientVersion: VERSION,
            platform: process.platform,
            mode: GATEWAY_CLIENT_MODES.UI,
            scopes: ["operator.admin", "operator.read", "operator.write", "operator.approvals"],
            caps: [
                GATEWAY_CLIENT_CAPS.AGENT_KIND,
                GATEWAY_CLIENT_CAPS.PLUGIN_APPROVALS,
                GATEWAY_CLIENT_CAPS.TASK_SUGGESTIONS,
                GATEWAY_CLIENT_CAPS.TOOL_EVENTS,
            ],
            instanceId: randomUUID(),
            minProtocol: MIN_CLIENT_PROTOCOL_VERSION,
            maxProtocol: PROTOCOL_VERSION,
            notifyOnStartupRetry: true,
            onHelloOk: (hello) => {
                this.pendingConnectError = undefined;
                this.hello = hello;
                this.resolveReady?.();
                this.onConnected?.();
            },
            onEvent: (evt) => {
                this.onEvent?.({
                    event: evt.event,
                    payload: evt.payload,
                    seq: evt.seq,
                });
            },
            onClose: (_code, reason) => {
                // Reset so waitForReady() blocks again until the next successful reconnect.
                this.readyPromise = new Promise((resolve) => {
                    this.resolveReady = resolve;
                });
                if (this.pendingConnectError && this.onConnectError) {
                    // Dedupe is per close-cycle: clearing here lets the next reconnect
                    // attempt report its own failure cause. Holding the guard until a
                    // successful hello froze the TUI on the first error forever (e.g. a
                    // later pairing-required failure and its approval hint never showed).
                    this.pendingConnectError = undefined;
                    return;
                }
                this.onDisconnected?.(reason);
            },
            onConnectError: (error) => this.notifyConnectError(error),
            onGap: (info) => {
                this.onGap?.(info);
            },
        });
    }
    static async connect(opts) {
        const connection = await resolveGatewayConnection(opts);
        return new GatewayChatClient(connection);
    }
    /** Connect to a target already selected and authenticated by a preceding Gateway probe. */
    static async connectBound(opts) {
        return new GatewayChatClient(await resolveBoundGatewayConnection(opts));
    }
    start() {
        void startGatewayClientWhenEventLoopReady(this.client, {
            clientOptions: { preauthHandshakeTimeoutMs: this.connection.preauthHandshakeTimeoutMs },
        })
            .then((readiness) => {
            if (!readiness.ready && !readiness.aborted) {
                this.notifyUnclosedConnectError(new Error("gateway event loop readiness timeout"));
            }
        })
            .catch((err) => {
            this.notifyUnclosedConnectError(err instanceof Error ? err : new Error(String(err)));
        });
    }
    notifyConnectError(error) {
        if (this.pendingConnectError) {
            return;
        }
        if (isRetryableGatewayStartupUnavailableError(error)) {
            return;
        }
        if (this.connection.deviceAuthScope &&
            readConnectErrorDetailCode(error.details) ===
                ConnectErrorDetailCodes.PAIRING_REQUIRED &&
            !error.message.includes("Pairing request sent.")) {
            error.message = [
                error.message,
                "Pairing request sent. Approve it in that gateway's Control UI (Settings -> Devices), or run `openclaw devices approve --latest` on the gateway host, then retry.",
            ].join("\n");
        }
        this.pendingConnectError = error;
        this.onConnectError?.(error);
    }
    notifyUnclosedConnectError(error) {
        const hasStructuredHandler = Boolean(this.onConnectError);
        this.notifyConnectError(error);
        if (!hasStructuredHandler) {
            this.onDisconnected?.(error.message);
        }
    }
    stop() {
        this.historyLifetime.abort();
        // Keep TUI teardown ordered after the transport closes. Otherwise the
        // late close callback can re-arm UI timers after shutdown cleared them.
        return this.client.stopAndWait();
    }
    async subscribeSessionEvents() {
        return await this.client.request("sessions.subscribe", {});
    }
    async waitForReady() {
        await this.readyPromise;
    }
    async sendChat(opts) {
        const runId = opts.runId ?? randomUUID();
        const response = await this.client.request("chat.send", {
            sessionKey: opts.sessionKey,
            ...(opts.agentId ? { agentId: opts.agentId } : {}),
            ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
            message: opts.message,
            thinking: opts.thinking,
            deliver: opts.deliver,
            timeoutMs: opts.timeoutMs,
            idempotencyKey: runId,
        });
        const acceptedRunId = normalizeOptionalString(response?.runId) ?? runId;
        const status = normalizeOptionalString(response?.status);
        return status ? { runId: acceptedRunId, status } : { runId: acceptedRunId };
    }
    async abortChat(opts) {
        const params = {
            sessionKey: opts.sessionKey,
            ...(opts.agentId ? { agentId: opts.agentId } : {}),
            ...(opts.runId ? { runId: opts.runId } : {}),
        };
        if (opts.runId) {
            return await this.client.request("chat.abort", params);
        }
        try {
            return await this.client.request("chat.abort", { ...params, preserveSideRuns: true });
        }
        catch (err) {
            // Protocol v4 peers reject unknown fields. Retry the shipped abort shape
            // so mixed-version TUI stops still work, even without BTW isolation.
            if (!isLegacyPreserveSideRunsError(err)) {
                throw err;
            }
            return await this.client.request("chat.abort", params);
        }
    }
    async loadHistory(opts) {
        const deadline = Date.now() + STARTUP_CHAT_HISTORY_RETRY_TIMEOUT_MS;
        for (;;) {
            this.historyLifetime.signal.throwIfAborted();
            try {
                return await this.client.request("chat.history", {
                    sessionKey: opts.sessionKey,
                    ...(opts.agentId ? { agentId: opts.agentId } : {}),
                    limit: opts.limit,
                });
            }
            catch (err) {
                if (Date.now() >= deadline || !isRetryableStartupUnavailable(err, "chat.history")) {
                    throw err;
                }
                await sleep(resolveStartupRetryDelayMs(err), this.historyLifetime.signal);
            }
        }
    }
    async listSessions(opts) {
        return await this.client.request("sessions.list", opts ?? {});
    }
    async resolveSession(opts) {
        return await this.client.request("sessions.resolve", opts);
    }
    async listAgents() {
        return await this.client.request("agents.list", {});
    }
    async patchSession(opts) {
        return await this.client.request("sessions.patch", opts);
    }
    async createSession(opts) {
        const params = {
            ...opts,
            emitCommandHooks: Boolean(opts.parentSessionKey),
        };
        try {
            return await this.client.request("sessions.create", params);
        }
        catch (err) {
            if (opts.succeedsParent === undefined || !isLegacySucceedsParentError(err)) {
                throw err;
            }
            const { succeedsParent: _succeedsParent, ...legacyParams } = params;
            if (!opts.succeedsParent) {
                // Older Gateways cannot express a linked parallel child. Preserve the
                // parent's lifecycle by retrying as an unlinked child, never a rollover.
                const { parentSessionKey: _parentSessionKey, emitCommandHooks: _emitCommandHooks, ...parallelParams } = legacyParams;
                return await this.client.request("sessions.create", parallelParams);
            }
            // Legacy rollover is equivalent to an explicit successor request.
            return await this.client.request("sessions.create", legacyParams);
        }
    }
    async resetSession(key, reason, opts) {
        return await this.client.request("sessions.reset", {
            key,
            ...(opts?.agentId ? { agentId: opts.agentId } : {}),
            ...(reason ? { reason } : {}),
        });
    }
    async getGatewayStatus() {
        return await this.client.request("status");
    }
    async listModels(opts) {
        const res = await this.client.request("models.list", opts ?? {});
        return Array.isArray(res?.models) ? res.models : [];
    }
    async listCommands(opts) {
        const res = await this.client.request("commands.list", opts ?? {});
        return Array.isArray(res?.commands) ? res.commands : [];
    }
    async listPluginApprovals() {
        return await this.client.request("plugin.approval.list", {});
    }
    async resolvePluginApproval(id, decision) {
        return await this.client.request("plugin.approval.resolve", {
            id,
            decision,
        });
    }
    getTaskSuggestionActionCapabilities() {
        const auth = this.hello?.auth;
        const methods = this.hello?.features?.methods;
        const capabilities = this.hello?.features?.capabilities;
        const allows = (method, scope) => Array.isArray(methods) &&
            methods.includes(method) &&
            Boolean(auth &&
                roleScopesAllow({
                    role: auth.role,
                    requestedScopes: [scope],
                    allowedScopes: auth.scopes,
                }));
        return {
            canAccept: allows("taskSuggestions.accept", "operator.admin"),
            canAcceptModes: Array.isArray(capabilities) &&
                capabilities.includes(GATEWAY_SERVER_CAPS.TASK_SUGGESTIONS_ACCEPT_MODES),
            canDismiss: allows("taskSuggestions.dismiss", "operator.write"),
        };
    }
    async listTaskSuggestions() {
        if (this.hello?.features?.methods?.includes("taskSuggestions.list") !== true) {
            return [];
        }
        const actions = this.getTaskSuggestionActionCapabilities();
        if (!actions.canAccept && !actions.canDismiss) {
            return [];
        }
        const result = await this.client.request("taskSuggestions.list", {});
        return result.suggestions;
    }
    async listCloudWorkerProfiles() {
        if (this.hello?.features?.methods?.includes("environments.list") !== true) {
            return [];
        }
        try {
            const result = await this.client.request("environments.list", {});
            return result.profiles?.map((profile) => profile.id) ?? [];
        }
        catch {
            // Cloud placement is optional; older or temporarily failing gateways stay quiet.
            return [];
        }
    }
    async acceptTaskSuggestion(taskId, mode, cloudProfileId) {
        const params = !mode || mode === "worktree"
            ? { taskId }
            : { taskId, mode, ...(cloudProfileId ? { cloudProfileId } : {}) };
        return await this.client.request("taskSuggestions.accept", params);
    }
    async dismissTaskSuggestion(taskId) {
        return await this.client.request("taskSuggestions.dismiss", { taskId });
    }
}
/**
 * Preserve a pre-probed Gateway route across an in-process handoff. This path
 * deliberately ignores global config and Gateway env overrides, including
 * credentials, while still applying the normal remote URL safety policy.
 */
async function resolveBoundGatewayConnection(opts) {
    const url = buildGatewayConnectionDetails({
        config: opts.config,
        url: opts.url,
        ignoreEnvUrlOverride: true,
    }).url;
    const explicitAuth = resolveExplicitGatewayAuth({ token: opts.token, password: opts.password });
    const edgeAuthConfig = normalizeEdgeAuthHeadersConfig(gatewayEdgeAuthValueForTarget({ config: opts.config, targetUrl: url }));
    const edgeAuthHeaders = await resolveEdgeAuthHeaders({
        config: opts.config,
        value: edgeAuthConfig,
        targetUrl: url,
        env: process.env,
    });
    return {
        url,
        deviceAuthScope: gatewayOriginScope(url),
        token: explicitAuth.token,
        password: explicitAuth.password,
        ...(edgeAuthHeaders ? { edgeAuthHeaders } : {}),
        ...(opts.tlsFingerprint ? { tlsFingerprint: opts.tlsFingerprint } : {}),
    };
}
async function resolveGatewayConnection(opts) {
    const config = getRuntimeConfig();
    const env = process.env;
    const gatewayAuthMode = config.gateway?.auth?.mode;
    const isRemoteMode = config.gateway?.mode === "remote";
    const urlOverride = resolveGatewayUrlOverride({ gatewayUrl: opts.url, env });
    const explicitAuth = resolveExplicitGatewayAuth({ token: opts.token, password: opts.password });
    const hasExplicitGatewayTarget = Boolean(urlOverride.url || env.OPENCLAW_GATEWAY_PORT?.trim() || isRemoteMode);
    const resumeMayMatchLocalTarget = opts.allowConfiguredAuthForExactTarget === true &&
        urlOverride.source === "cli" &&
        !isRemoteMode &&
        !env.OPENCLAW_GATEWAY_PORT?.trim();
    const activeLocalGatewayPort = !hasExplicitGatewayTarget || resumeMayMatchLocalTarget
        ? await readActiveGatewayLockPort()
        : undefined;
    if (!urlOverride.source &&
        gatewayAuthMode !== "none" &&
        gatewayAuthMode !== "trusted-proxy" &&
        !isRemoteMode) {
        try {
            assertExplicitGatewayAuthModeWhenBothConfigured(config);
        }
        catch (err) {
            throwGatewayAuthResolutionError(formatErrorMessage(err));
        }
    }
    const bootstrap = await resolveGatewayClientBootstrap({
        config,
        gatewayUrl: urlOverride.source === "cli" ? urlOverride.url : undefined,
        explicitAuth,
        env,
        authPolicy: "interactive",
        allowConfiguredAuthForExactTarget: opts.allowConfiguredAuthForExactTarget,
        suppressEnvAuthFallback: opts.suppressEnvAuthFallback,
        ...(activeLocalGatewayPort ? { localPortOverride: activeLocalGatewayPort } : {}),
        explicitTlsFingerprint: opts.tlsFingerprint,
        allowStoredOriginAuth: hasStoredOriginDeviceAuth,
        overrideAuthErrorHint: "Fix: pass --token or --password once to request pairing, approve it in that gateway's Control UI (Settings -> Devices), then retry with the same credential so OpenClaw can store the device token.",
        buildConnectionDetails: buildGatewayConnectionDetails,
    });
    const hasStoredOriginAuth = Boolean(bootstrap.deviceAuthScope && hasStoredOriginDeviceAuth(bootstrap.deviceAuthScope));
    const missingSharedAuth = bootstrap.authFailureReason === "Missing gateway auth credentials." ||
        bootstrap.authFailureReason === "Missing gateway auth token." ||
        bootstrap.authFailureReason === "Missing gateway auth password.";
    if (bootstrap.authFailureReason && (!missingSharedAuth || !hasStoredOriginAuth)) {
        throwGatewayAuthResolutionError(bootstrap.authFailureReason);
    }
    const edgeAuthConfig = normalizeEdgeAuthHeadersConfig(gatewayEdgeAuthValueForTarget({ config, targetUrl: bootstrap.url }));
    const edgeAuthHeaders = await resolveEdgeAuthHeaders({
        config,
        value: edgeAuthConfig,
        targetUrl: bootstrap.url,
        env,
    });
    return {
        url: bootstrap.url,
        deviceAuthScope: bootstrap.deviceAuthScope,
        token: bootstrap.auth.token,
        password: bootstrap.auth.password,
        ...(edgeAuthHeaders ? { edgeAuthHeaders } : {}),
        ...(bootstrap.tlsFingerprint ? { tlsFingerprint: bootstrap.tlsFingerprint } : {}),
    };
}
