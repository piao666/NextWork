import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { readResponseWithLimit } from "../infra/http-body.js";
const GITHUB_OAUTH_CLIENT_ID = "Ov23liUjOXHi28w2fDlH";
const GITHUB_OAUTH_DEVICE_CODE_URL = "https://github.com/login/device/code";
const GITHUB_OAUTH_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_OAUTH_VERIFICATION_URL = "https://github.com/login/device";
// gh auth login --with-token requires repo, read:org, and gist. workflow is
// additionally required to publish branches that modify workflow files.
const GITHUB_OAUTH_SCOPE = "repo workflow read:org gist offline_access";
const GITHUB_OAUTH_REQUEST_TIMEOUT_MS = 30000;
const GITHUB_OAUTH_RESPONSE_MAX_BYTES = 16 * 1024;
const GITHUB_OAUTH_STRING_MAX_CHARS = 2 * 1024;
const GITHUB_OAUTH_SCOPE_MAX_CHARS = 4 * 1024;
const GITHUB_OAUTH_SCOPE_MAX_COUNT = 32;
const GITHUB_OAUTH_SCOPE_MAX_LENGTH = 64;
const GITHUB_OAUTH_ERROR_TEXT_MAX_CHARS = 2 * 1024;
const GITHUB_OAUTH_MAX_DURATION_SECONDS = 366 * 24 * 60 * 60;
const GITHUB_OAUTH_MAX_INTERVAL_SECONDS = 60 * 60;
function githubOAuthProtocolError(surface) {
    return new Error(`GitHub OAuth ${surface} response was invalid`);
}
function readBoundedString(value, surface, maxChars = GITHUB_OAUTH_STRING_MAX_CHARS) {
    if (typeof value !== "string" ||
        value.length === 0 ||
        value.length > maxChars ||
        value.trim() !== value) {
        throw githubOAuthProtocolError(surface);
    }
    return value;
}
function readOptionalBoundedString(value, surface, maxChars) {
    if (value === undefined) {
        return undefined;
    }
    return readBoundedString(value, surface, maxChars);
}
function readPositiveInteger(value, surface, max) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > max) {
        throw githubOAuthProtocolError(surface);
    }
    return value;
}
function readOptionalErrorUri(value, surface) {
    const raw = readOptionalBoundedString(value, surface, GITHUB_OAUTH_ERROR_TEXT_MAX_CHARS);
    if (raw === undefined) {
        return undefined;
    }
    let parsed;
    try {
        parsed = new URL(raw);
    }
    catch {
        throw githubOAuthProtocolError(surface);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        throw githubOAuthProtocolError(surface);
    }
    return raw;
}
function normalizeGitHubScopes(value, surface) {
    if (typeof value !== "string" || value.length > GITHUB_OAUTH_SCOPE_MAX_CHARS) {
        throw githubOAuthProtocolError(surface);
    }
    const scopes = value
        .split(/[\s,]+/u)
        .filter(Boolean)
        .map((scope) => {
        if (scope.length > GITHUB_OAUTH_SCOPE_MAX_LENGTH || !/^[a-z0-9:_-]+$/u.test(scope)) {
            throw githubOAuthProtocolError(surface);
        }
        return scope;
    });
    const normalized = [...new Set(scopes)].toSorted();
    if (normalized.length > GITHUB_OAUTH_SCOPE_MAX_COUNT) {
        throw githubOAuthProtocolError(surface);
    }
    return normalized;
}
function parseGitHubOAuthTokenPair(record, surface) {
    if (record.token_type !== "bearer") {
        throw githubOAuthProtocolError(surface);
    }
    const scopes = normalizeGitHubScopes(record.scope, surface);
    if (!scopes.includes("repo") ||
        !scopes.includes("workflow") ||
        !scopes.includes("read:org") ||
        !scopes.includes("gist")) {
        throw githubOAuthProtocolError(surface);
    }
    return {
        accessToken: readBoundedString(record.access_token, surface),
        tokenType: "bearer",
        scopes,
        expiresInSeconds: readPositiveInteger(record.expires_in, surface, GITHUB_OAUTH_MAX_DURATION_SECONDS),
        refreshToken: readBoundedString(record.refresh_token, surface),
        refreshTokenExpiresInSeconds: readPositiveInteger(record.refresh_token_expires_in, surface, GITHUB_OAUTH_MAX_DURATION_SECONDS),
    };
}
const GITHUB_OAUTH_ERROR_CODES = new Set([
    "authorization_pending",
    "slow_down",
    "expired_token",
    "unsupported_grant_type",
    "incorrect_client_credentials",
    "incorrect_device_code",
    "bad_verification_code",
    "access_denied",
    "device_flow_disabled",
    "unverified_user_email",
    "bad_refresh_token",
]);
function isGitHubOAuthErrorCode(value) {
    return typeof value === "string" && GITHUB_OAUTH_ERROR_CODES.has(value);
}
function parseGitHubOAuthError(record, surface) {
    const code = record.error;
    if (!isGitHubOAuthErrorCode(code)) {
        throw githubOAuthProtocolError(surface);
    }
    const intervalSeconds = record.interval === undefined
        ? undefined
        : readPositiveInteger(record.interval, surface, GITHUB_OAUTH_MAX_INTERVAL_SECONDS);
    const errorDescription = readOptionalBoundedString(record.error_description, surface, GITHUB_OAUTH_ERROR_TEXT_MAX_CHARS);
    const errorUri = readOptionalErrorUri(record.error_uri, surface);
    return {
        code,
        ...(errorDescription !== undefined ? { errorDescription } : {}),
        ...(errorUri !== undefined ? { errorUri } : {}),
        ...(intervalSeconds !== undefined ? { intervalSeconds } : {}),
    };
}
function parseJsonObject(bytes, surface) {
    let parsed;
    try {
        parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }
    catch {
        throw githubOAuthProtocolError(surface);
    }
    const record = asOptionalRecord(parsed);
    if (!record) {
        throw githubOAuthProtocolError(surface);
    }
    return record;
}
async function postGitHubOAuthForm(url, form, surface, options) {
    const timeoutMs = resolveTimerTimeoutMs(options.timeoutMs, GITHUB_OAUTH_REQUEST_TIMEOUT_MS, 1);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form,
        signal,
    });
    const bytes = await readResponseWithLimit(response, GITHUB_OAUTH_RESPONSE_MAX_BYTES, {
        chunkTimeoutMs: timeoutMs,
        timeoutMs,
        onOverflow: () => githubOAuthProtocolError(surface),
        onIdleTimeout: () => githubOAuthProtocolError(surface),
        onTimeout: () => githubOAuthProtocolError(surface),
    });
    return { response, body: parseJsonObject(bytes, surface) };
}
function throwGitHubOAuthHttpError(response, surface) {
    throw new Error(`GitHub OAuth ${surface} request failed (HTTP ${response.status})`);
}
export async function requestGitHubOAuthDeviceCode(options = {}) {
    const { response, body } = await postGitHubOAuthForm(GITHUB_OAUTH_DEVICE_CODE_URL, new URLSearchParams({
        client_id: GITHUB_OAUTH_CLIENT_ID,
        scope: GITHUB_OAUTH_SCOPE,
    }), "device authorization", options);
    if (!response.ok) {
        throwGitHubOAuthHttpError(response, "device authorization");
    }
    const deviceCode = readBoundedString(body.device_code, "device authorization");
    const userCode = readBoundedString(body.user_code, "device authorization", 64);
    if (!/^[A-Za-z0-9_-]{40}$/u.test(deviceCode) || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(userCode)) {
        throw githubOAuthProtocolError("device authorization");
    }
    if (body.verification_uri !== GITHUB_OAUTH_VERIFICATION_URL) {
        throw githubOAuthProtocolError("device authorization");
    }
    return {
        deviceCode,
        userCode,
        verificationUri: GITHUB_OAUTH_VERIFICATION_URL,
        expiresInSeconds: readPositiveInteger(body.expires_in, "device authorization", GITHUB_OAUTH_MAX_DURATION_SECONDS),
        intervalSeconds: readPositiveInteger(body.interval, "device authorization", GITHUB_OAUTH_MAX_INTERVAL_SECONDS),
    };
}
// Each call performs one poll. The lifecycle owner schedules the next attempt and
// applies GitHub's cumulative slow_down floor using the returned interval.
export async function pollGitHubOAuthDeviceToken(params) {
    const deviceCode = readBoundedString(params.deviceCode, "device token");
    if (!/^[A-Za-z0-9_-]{40}$/u.test(deviceCode)) {
        throw githubOAuthProtocolError("device token");
    }
    const { response, body } = await postGitHubOAuthForm(GITHUB_OAUTH_ACCESS_TOKEN_URL, new URLSearchParams({
        client_id: GITHUB_OAUTH_CLIENT_ID,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }), "device token", params);
    if (body.error !== undefined && body.access_token !== undefined) {
        throw githubOAuthProtocolError("device token");
    }
    if (body.error !== undefined) {
        const { code, intervalSeconds, ...details } = parseGitHubOAuthError(body, "device token");
        switch (code) {
            case "authorization_pending":
                return { status: code, ...details };
            case "slow_down":
                return {
                    status: code,
                    ...details,
                    ...(intervalSeconds !== undefined ? { intervalSeconds } : {}),
                };
            case "expired_token":
            case "access_denied":
                return { status: code, ...details };
            default:
                return { status: "error", code, ...details };
        }
    }
    if (!response.ok) {
        throwGitHubOAuthHttpError(response, "device token");
    }
    return {
        status: "authorized",
        tokens: parseGitHubOAuthTokenPair(body, "device token"),
    };
}
export async function refreshGitHubOAuthToken(params) {
    const refreshToken = readBoundedString(params.refreshToken, "token refresh");
    // Device-flow refresh is a public-client exchange. Sending a bundled client
    // secret would not make it confidential and is not required by GitHub.
    const { response, body } = await postGitHubOAuthForm(GITHUB_OAUTH_ACCESS_TOKEN_URL, new URLSearchParams({
        client_id: GITHUB_OAUTH_CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
    }), "token refresh", params);
    if (body.error !== undefined && body.access_token !== undefined) {
        throw githubOAuthProtocolError("token refresh");
    }
    if (body.error !== undefined) {
        const { code, errorDescription, errorUri } = parseGitHubOAuthError(body, "token refresh");
        return {
            status: "error",
            code,
            ...(errorDescription !== undefined ? { errorDescription } : {}),
            ...(errorUri !== undefined ? { errorUri } : {}),
        };
    }
    if (!response.ok) {
        throwGitHubOAuthHttpError(response, "token refresh");
    }
    return {
        status: "refreshed",
        tokens: parseGitHubOAuthTokenPair(body, "token refresh"),
    };
}
