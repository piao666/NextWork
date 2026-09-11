import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { gatewayOriginScope } from "../../packages/gateway-client/src/gateway-origin-scope.js";
import { coerceSecretRef, normalizeSecretInputString, } from "../config/types.secrets.js";
import { registerSecretValueForRedaction } from "../logging/secret-redaction-registry.js";
import { materializeSecretInput } from "../secrets/resolve-secret-input-string.js";
import { findEdgeAuthIssue } from "../shared/gateway-edge-auth-headers.js";
function normalizeEdgeAuthSecretInput(value, headerName) {
    const ref = coerceSecretRef(value);
    if (ref) {
        return ref;
    }
    const literal = normalizeSecretInputString(value);
    if (literal) {
        return literal;
    }
    throw new Error(`invalid gateway.remote.edgeAuth header "${headerName}": expected a non-empty SecretInput`);
}
export function normalizeEdgeAuthHeadersConfig(value) {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!isRecord(value)) {
        throw new Error("invalid gateway.remote.edgeAuth: expected a header map");
    }
    const shapeIssue = findEdgeAuthIssue(value);
    if (shapeIssue) {
        throw new Error(shapeIssue.message);
    }
    const entries = Object.entries(value);
    const normalizedEntries = entries.map(([headerName, input]) => {
        return [headerName, normalizeEdgeAuthSecretInput(input, headerName)];
    });
    return Object.fromEntries(normalizedEntries);
}
export async function resolveEdgeAuthHeaders(params) {
    if (!params.value) {
        return undefined;
    }
    let protocol;
    try {
        protocol = new URL(params.targetUrl).protocol;
    }
    catch {
        throw new Error("gateway.remote.edgeAuth requires a wss:// connection target");
    }
    if (protocol !== "wss:") {
        throw new Error("gateway.remote.edgeAuth requires a wss:// connection target");
    }
    const resolvedEntries = await Promise.all(Object.entries(params.value).map(async ([headerName, input]) => {
        const value = await materializeSecretInput({
            config: params.config,
            value: input,
            env: params.env,
        });
        if (!value) {
            throw new Error(`gateway.remote.edgeAuth header "${headerName}" resolved empty`);
        }
        registerSecretValueForRedaction(value);
        return [headerName, value];
    }));
    return Object.freeze(Object.fromEntries(resolvedEntries));
}
export function gatewayEdgeAuthValueForTarget(params) {
    const remote = params.config.gateway?.remote;
    if (!remote?.url || gatewayOriginScope(params.targetUrl) !== gatewayOriginScope(remote.url)) {
        return undefined;
    }
    return remote.edgeAuth;
}
