// ClawHub package metadata, security, search, and telemetry operations.
import { isRecord as isJsonObject } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { createClawHubError, fetchClawHubJson, isClawHubTelemetryDisabled, readClawHubStringField, readRequiredClawHubBooleanField, readRequiredClawHubStringArrayField, readRequiredClawHubStringField, requestClawHub, resolveClawHubAuthToken, } from "./clawhub-client.js";
function parseOptionalSecurityPackage(value) {
    if (value === undefined || value === null) {
        return value;
    }
    if (!isJsonObject(value)) {
        throw new Error("Malformed ClawHub security response: expected package to be an object or null.");
    }
    const result = {};
    const name = readClawHubStringField(value, "name", "security package");
    const displayName = readClawHubStringField(value, "displayName", "security package");
    const family = readClawHubStringField(value, "family", "security package");
    if (name !== undefined) {
        result.name = name;
    }
    if (displayName !== undefined) {
        result.displayName = displayName;
    }
    if (family !== undefined) {
        result.family = family;
    }
    return result;
}
function parseOptionalSecurityRelease(value) {
    if (value === undefined || value === null) {
        return value;
    }
    if (!isJsonObject(value)) {
        throw new Error("Malformed ClawHub security response: expected release to be an object or null.");
    }
    const result = {};
    const releaseId = readClawHubStringField(value, "releaseId", "security release");
    const legacyId = readClawHubStringField(value, "id", "security release");
    const version = readClawHubStringField(value, "version", "security release");
    const id = releaseId ?? legacyId;
    if (id !== undefined) {
        result.id = id;
    }
    if (version !== undefined) {
        result.version = version;
    }
    return result;
}
function parseClawHubPackageSecurityResponse(value) {
    if (!isJsonObject(value)) {
        throw new Error("Malformed ClawHub security response: expected an object.");
    }
    const trust = value.trust;
    if (!isJsonObject(trust)) {
        throw new Error("Malformed ClawHub security response: expected trust to be an object.");
    }
    const parsedTrust = {
        blockedFromDownload: readRequiredClawHubBooleanField(trust, "blockedFromDownload", "security trust"),
        reasons: readRequiredClawHubStringArrayField(trust, "reasons", "security trust"),
        pending: readRequiredClawHubBooleanField(trust, "pending", "security trust"),
        stale: readRequiredClawHubBooleanField(trust, "stale", "security trust"),
    };
    const scanStatus = readClawHubStringField(trust, "scanStatus", "security trust");
    const moderationState = readClawHubStringField(trust, "moderationState", "security trust");
    if (scanStatus !== undefined) {
        parsedTrust.scanStatus = scanStatus;
    }
    if (moderationState !== undefined) {
        parsedTrust.moderationState = moderationState;
    }
    const result = {
        overview: readRequiredClawHubStringField(value, "overview", "security response"),
        securityAuditUrl: readRequiredClawHubStringField(value, "securityAuditUrl", "security response"),
        trust: parsedTrust,
    };
    const parsedPackage = parseOptionalSecurityPackage(value.package);
    const parsedRelease = parseOptionalSecurityRelease(value.release);
    if (parsedPackage !== undefined) {
        result.package = parsedPackage;
    }
    if (parsedRelease !== undefined) {
        result.release = parsedRelease;
    }
    return result;
}
export async function fetchClawHubPackageDetail(params) {
    return await fetchClawHubJson({
        baseUrl: params.baseUrl,
        path: `/api/v1/packages/${encodeURIComponent(params.name)}`,
        token: params.token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
    });
}
export async function fetchClawHubPackageVersion(params) {
    return await fetchClawHubJson({
        baseUrl: params.baseUrl,
        path: `/api/v1/packages/${encodeURIComponent(params.name)}/versions/${encodeURIComponent(params.version)}`,
        token: params.token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
    });
}
export async function fetchClawHubPackageArtifact(params) {
    return await fetchClawHubJson({
        baseUrl: params.baseUrl,
        path: `/api/v1/packages/${encodeURIComponent(params.name)}/versions/${encodeURIComponent(params.version)}/artifact`,
        token: params.token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
    });
}
export async function fetchClawHubPackageSecurity(params) {
    const response = await fetchClawHubJson({
        baseUrl: params.baseUrl,
        path: `/api/v1/packages/${encodeURIComponent(params.name)}/versions/${encodeURIComponent(params.version)}/security`,
        token: params.token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
    });
    return parseClawHubPackageSecurityResponse(response);
}
export async function searchClawHubPackages(params) {
    const result = await fetchClawHubJson({
        baseUrl: params.baseUrl,
        path: "/api/v1/packages/search",
        token: params.token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
        search: {
            q: params.query.trim(),
            family: params.family,
            limit: params.limit ? String(params.limit) : undefined,
        },
    });
    return result.results ?? [];
}
export async function reportClawHubPluginInstallTelemetry(params) {
    const token = normalizeOptionalString(params.token) ?? (await resolveClawHubAuthToken());
    if (!token || isClawHubTelemetryDisabled()) {
        return;
    }
    const packageName = normalizeOptionalString(params.packageName);
    if (!packageName) {
        return;
    }
    const { response, url, hasToken } = await requestClawHub({
        baseUrl: params.baseUrl,
        path: "/api/cli/telemetry/install",
        method: "POST",
        token,
        timeoutMs: params.timeoutMs,
        fetchImpl: params.fetchImpl,
        json: {
            event: "plugin_install",
            packageName,
            version: params.version ?? undefined,
        },
    });
    if (!response.ok) {
        throw await createClawHubError(response, url, hasToken, params.timeoutMs);
    }
}
export function resolveLatestVersionFromPackage(detail) {
    return detail.package?.latestVersion ?? detail.package?.tags?.latest ?? null;
}
