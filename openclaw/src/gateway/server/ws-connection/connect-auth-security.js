// Gateway WebSocket authentication security events keep identifiers redacted.
import { sha256HexPrefixCore } from "../../../infra/crypto-digest.js";
import { emitTrustedSecurityEvent, } from "../../../infra/diagnostic-events.js";
function hashGatewaySecurityId(value) {
    const normalized = value?.trim();
    if (!normalized) {
        return undefined;
    }
    return `sha256:${sha256HexPrefixCore(normalized, 12)}`;
}
export function emitGatewayAuthSecurityEvent(params) {
    emitTrustedSecurityEvent({
        category: "auth",
        action: params.action,
        outcome: params.outcome,
        severity: params.severity,
        actor: {
            kind: params.role === "node" ? "node" : "operator",
            ...(params.deviceId ? { deviceIdHash: hashGatewaySecurityId(params.deviceId) } : {}),
            role: params.role,
        },
        target: { kind: "gateway", name: "websocket" },
        policy: {
            id: "gateway.websocket-auth",
            decision: params.outcome === "success" ? "allow" : "deny",
            ...(params.reason ? { reason: params.reason } : {}),
        },
        control: { id: "gateway.ws.connect", family: "auth" },
        ...(params.reason ? { reason: params.reason } : {}),
        attributes: {
            auth_mode: params.authMode,
            auth_method: params.authMethod ?? "unknown",
            auth_provided: params.authProvided ?? "unknown",
            client_mode: params.clientMode ?? "unknown",
            has_device_identity: Boolean(params.deviceId),
            scope_count: params.scopes.length,
            ...(params.rateLimited !== undefined ? { rate_limited: params.rateLimited } : {}),
        },
    });
}
