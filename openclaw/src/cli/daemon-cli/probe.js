// Gateway status probe helper used by `gateway status` service diagnostics.
import { redactSensitiveUrlLikeString } from "@openclaw/net-policy/redact-sensitive-url";
import { classifyGatewayConnectFailure, ConnectErrorDetailCodes, readConnectErrorDetailCode, } from "../../../packages/gateway-protocol/src/connect-error-details.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { createLazyImportLoader } from "../../shared/lazy-promise.js";
import { withProgress } from "../progress.js";
const probeGatewayModuleLoader = createLazyImportLoader(() => import("../../gateway/probe.js"));
const CONNECT_ERROR_DETAIL_CODE_VALUES = new Set(Object.values(ConnectErrorDetailCodes));
async function loadProbeGatewayModule() {
    return await probeGatewayModuleLoader.load();
}
function resolveProbeFailureMessage(result) {
    const closeHint = result.close
        ? `gateway closed (${result.close.code}): ${result.close.reason}`
        : null;
    if (closeHint && (!result.error || result.error === "timeout")) {
        return closeHint;
    }
    return result.error ?? closeHint ?? "gateway probe failed";
}
function projectGatewayConnectFailure(params) {
    // Daemon status is serialized for diagnostics, so raw gateway details must
    // stop here; only closed classification facts may cross this boundary.
    const failure = classifyGatewayConnectFailure(params);
    const detailCode = readConnectErrorDetailCode(params.details);
    return {
        kind: failure.kind,
        ...(detailCode && CONNECT_ERROR_DETAIL_CODE_VALUES.has(detailCode) ? { detailCode } : {}),
    };
}
/** Probe Gateway connectivity or read-capability status with optional RPC verification. */
export async function probeGatewayStatus(opts) {
    const kind = (opts.requireRpc ? "read" : "connect");
    try {
        const result = await withProgress({
            label: "Checking gateway status...",
            indeterminate: true,
            enabled: opts.json !== true,
        }, async () => {
            if (opts.requireRpc) {
                const allowRpcConfigCredentials = opts.allowRpcConfigCredentials !== false;
                if (!allowRpcConfigCredentials && !opts.token && !opts.password) {
                    throw new Error("gateway status RPC skipped because configured gateway credentials are disabled for this status request");
                }
                const { resolveProbeAuthSummary } = await loadProbeGatewayModule();
                const { callGateway } = await import("../../gateway/call.js");
                let auth;
                let server;
                await callGateway({
                    url: opts.url,
                    localPortOverride: opts.localPortOverride,
                    token: opts.token,
                    password: opts.password,
                    tlsFingerprint: opts.tlsFingerprint,
                    preauthHandshakeTimeoutMs: opts.preauthHandshakeTimeoutMs,
                    ...(allowRpcConfigCredentials && opts.config ? { config: opts.config } : {}),
                    method: "status",
                    timeoutMs: opts.timeoutMs,
                    sharedStateMode: "read-only",
                    ...(opts.configPath ? { configPath: opts.configPath } : {}),
                    onHelloOk: (hello) => {
                        auth = resolveProbeAuthSummary({
                            role: hello.auth.role,
                            scopes: hello.auth.scopes,
                            authMetadataPresent: true,
                        });
                        server = hello.server;
                    },
                });
                return { ok: true, auth, server };
            }
            const { probeGateway } = await loadProbeGatewayModule();
            return await probeGateway({
                url: opts.url,
                ...(opts.config ? { config: opts.config } : {}),
                auth: {
                    token: opts.token,
                    password: opts.password,
                },
                tlsFingerprint: opts.tlsFingerprint,
                ...(opts.preauthHandshakeTimeoutMs !== undefined
                    ? { preauthHandshakeTimeoutMs: opts.preauthHandshakeTimeoutMs }
                    : {}),
                timeoutMs: opts.timeoutMs,
                includeDetails: false,
            });
        });
        const auth = result.auth;
        const server = result.server;
        const serverSummary = server ? { server } : {};
        const version = server?.version ?? null;
        if (result.ok) {
            return {
                ok: true,
                kind,
                capability: kind === "read"
                    ? auth?.capability && auth.capability !== "unknown"
                        ? auth.capability
                        : "read_only"
                    : auth?.capability,
                auth,
                ...serverSummary,
                ...(version != null ? { version } : {}),
            };
        }
        const error = redactSensitiveUrlLikeString(resolveProbeFailureMessage(result));
        return {
            ok: false,
            kind,
            capability: auth?.capability,
            auth,
            ...serverSummary,
            ...(version != null ? { version } : {}),
            connectFailure: projectGatewayConnectFailure({
                details: result.connectErrorDetails,
                message: error,
                reason: result.close?.reason,
            }),
            // Probe failure text can echo the credential-bearing target URL (close
            // reasons, transport errors); status renderers print it verbatim.
            error,
        };
    }
    catch (err) {
        const error = redactSensitiveUrlLikeString(formatErrorMessage(err));
        return {
            ok: false,
            kind,
            connectFailure: projectGatewayConnectFailure({ message: error }),
            error,
        };
    }
}
