import { sha256HexPrefixCore } from "../../infra/crypto-digest.js";
import { emitTrustedSecurityEvent, } from "../../infra/diagnostic-events.js";
function hashDeviceSecurityId(value) {
    const normalized = value?.trim();
    if (!normalized) {
        return undefined;
    }
    return `sha256:${sha256HexPrefixCore(normalized, 12)}`;
}
export function emitDeviceManagementSecurityEvent(params) {
    emitTrustedSecurityEvent({
        category: "auth",
        action: params.action,
        outcome: params.outcome,
        severity: params.severity,
        actor: {
            kind: "operator",
            ...(params.authz.callerDeviceId
                ? { deviceIdHash: hashDeviceSecurityId(params.authz.callerDeviceId) }
                : {}),
            role: params.authz.isAdminCaller ? "admin" : "operator",
        },
        target: {
            kind: "device",
            ...(params.targetDeviceId ? { idHash: hashDeviceSecurityId(params.targetDeviceId) } : {}),
        },
        policy: {
            id: params.policyId,
            decision: params.decision,
            ...(params.reason ? { reason: params.reason } : {}),
        },
        control: { id: params.controlId, family: "auth" },
        ...(params.reason ? { reason: params.reason } : {}),
        ...(params.attributes ? { attributes: params.attributes } : {}),
    });
}
