// Shared exec approval types and mode normalization.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
export const EXEC_TARGET_VALUES = ["auto", "sandbox", "gateway", "node"];
export function normalizeExecHost(value) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "sandbox" || normalized === "gateway" || normalized === "node") {
        return normalized;
    }
    return null;
}
export function normalizeExecTarget(value) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "auto") {
        return normalized;
    }
    return normalizeExecHost(normalized);
}
export function requireValidExecTarget(value) {
    if (value == null) {
        return null;
    }
    if (typeof value !== "string") {
        throw new Error(`Invalid exec host value type ${typeof value}. Allowed values: ${EXEC_TARGET_VALUES.join(", ")}.`);
    }
    const normalized = normalizeOptionalLowercaseString(value);
    if (!normalized) {
        return null;
    }
    const target = normalizeExecTarget(normalized);
    if (target) {
        return target;
    }
    throw new Error(`Invalid exec host "${value}". Allowed values: ${EXEC_TARGET_VALUES.join(", ")}.`);
}
export function normalizeExecSecurity(value) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "deny" || normalized === "allowlist" || normalized === "full") {
        return normalized;
    }
    return null;
}
export function normalizeExecAsk(value) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "off" || normalized === "on-miss" || normalized === "always") {
        return normalized;
    }
    return null;
}
export function normalizeExecMode(value) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "deny" ||
        normalized === "allowlist" ||
        normalized === "ask" ||
        normalized === "auto" ||
        normalized === "full") {
        return normalized;
    }
    return null;
}
export function resolveExecModeFromPolicy(params) {
    if (params.security === "deny") {
        return "deny";
    }
    if (params.security === "allowlist" && params.ask === "off") {
        return "allowlist";
    }
    if (params.security === "full" && params.ask !== "always") {
        return "full";
    }
    return "ask";
}
export function resolveExecPolicyForMode(mode) {
    switch (mode) {
        case "deny":
            return { security: "deny", ask: "off", autoReview: false };
        case "allowlist":
            return { security: "allowlist", ask: "off", autoReview: false };
        case "ask":
            return { security: "allowlist", ask: "on-miss", autoReview: false };
        case "auto":
            return { security: "allowlist", ask: "on-miss", autoReview: true };
        case "full":
            return { security: "full", ask: "off", autoReview: false };
    }
    const exhaustiveMode = mode;
    throw new Error(`Unsupported exec mode: ${String(exhaustiveMode)}`);
}
export function resolveExecModePolicy(params) {
    if (!params.mode) {
        return {
            mode: resolveExecModeFromPolicy({ security: params.security, ask: params.ask }),
            security: params.security,
            ask: params.ask,
            autoReview: false,
        };
    }
    return {
        mode: params.mode,
        ...resolveExecPolicyForMode(params.mode),
    };
}
// Keep CLI + gateway defaults in sync.
export const DEFAULT_EXEC_APPROVAL_TIMEOUT_MS = 1800000;
