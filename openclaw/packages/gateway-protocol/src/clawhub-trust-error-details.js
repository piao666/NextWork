import { isProtocolRecord } from "./protocol-value-normalization.js";
/** Structured ClawHub trust details carried in gateway error payloads. */
export const ClawHubTrustErrorCodes = {
    SECURITY_UNAVAILABLE: "clawhub_security_unavailable",
    DOWNLOAD_BLOCKED: "clawhub_download_blocked",
};
function normalizeNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}
export function isClawHubTrustErrorCode(value) {
    return (value === ClawHubTrustErrorCodes.SECURITY_UNAVAILABLE ||
        value === ClawHubTrustErrorCodes.DOWNLOAD_BLOCKED);
}
export function buildClawHubTrustErrorDetails(params) {
    if (!params.code && !params.version && !params.warning) {
        return undefined;
    }
    return {
        ...(params.code ? { clawhubTrustCode: params.code } : {}),
        ...(params.version ? { version: params.version } : {}),
        ...(params.warning ? { warning: params.warning } : {}),
    };
}
export function readClawHubTrustErrorDetails(details) {
    if (!isProtocolRecord(details)) {
        return undefined;
    }
    const raw = details;
    const code = isClawHubTrustErrorCode(raw.clawhubTrustCode) ? raw.clawhubTrustCode : undefined;
    const version = normalizeNonEmptyString(raw.version);
    const warning = normalizeNonEmptyString(raw.warning);
    if (!code && !version && !warning) {
        return undefined;
    }
    return {
        ...(code ? { clawhubTrustCode: code } : {}),
        ...(version ? { version } : {}),
        ...(warning ? { warning } : {}),
    };
}
