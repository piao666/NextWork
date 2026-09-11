// Resolves package version metadata for CLI and library callers.
import { createRequire } from "node:module";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveLoadedCommitHash } from "./infra/git-commit.js";
const CORE_PACKAGE_NAME = "openclaw";
const PACKAGE_JSON_CANDIDATES = [
    "../package.json",
    "../../package.json",
    "../../../package.json",
    "./package.json",
];
const BUILD_INFO_CANDIDATES = [
    "../build-info.json",
    "../../build-info.json",
    "./build-info.json",
];
function readVersionFromJsonCandidates(moduleUrl, candidates, opts = {}) {
    try {
        const require = createRequire(moduleUrl);
        for (const candidate of candidates) {
            try {
                const parsed = require(candidate);
                const version = normalizeOptionalString(parsed.version);
                if (!version) {
                    continue;
                }
                if (opts.requirePackageName && parsed.name !== CORE_PACKAGE_NAME) {
                    continue;
                }
                return version;
            }
            catch {
                // ignore missing or unreadable candidate
            }
        }
        return null;
    }
    catch {
        return null;
    }
}
function readBuildIdFromJsonCandidates(moduleUrl) {
    try {
        const require = createRequire(moduleUrl);
        for (const candidate of BUILD_INFO_CANDIDATES) {
            try {
                const parsed = require(candidate);
                const buildId = normalizeOptionalString(parsed.buildId);
                if (buildId && buildId.length <= 96) {
                    return buildId;
                }
            }
            catch {
                // ignore missing or unreadable candidate
            }
        }
        return null;
    }
    catch {
        return null;
    }
}
function firstNonEmpty(...values) {
    for (const value of values) {
        const trimmed = normalizeOptionalString(value);
        if (trimmed && trimmed.toLowerCase() !== "undefined" && trimmed.toLowerCase() !== "null") {
            return trimmed;
        }
    }
    return undefined;
}
export function readVersionFromPackageJsonForModuleUrl(moduleUrl) {
    return readVersionFromJsonCandidates(moduleUrl, PACKAGE_JSON_CANDIDATES, {
        requirePackageName: true,
    });
}
export function readVersionFromBuildInfoForModuleUrl(moduleUrl) {
    return readVersionFromJsonCandidates(moduleUrl, BUILD_INFO_CANDIDATES);
}
export function readBuildIdFromBuildInfoForModuleUrl(moduleUrl) {
    return readBuildIdFromJsonCandidates(moduleUrl);
}
export function resolveVersionFromModuleUrl(moduleUrl) {
    return (readVersionFromPackageJsonForModuleUrl(moduleUrl) ||
        readVersionFromBuildInfoForModuleUrl(moduleUrl));
}
export function resolveBinaryVersion(params) {
    return (resolveVersionFromModuleUrl(params.moduleUrl) ||
        firstNonEmpty(params.bundledVersion) ||
        params.fallback ||
        "0.0.0");
}
const RUNTIME_SERVICE_VERSION_FALLBACK = "unknown";
export function resolveUsableRuntimeVersion(version) {
    const trimmed = normalizeOptionalString(version);
    // "0.0.0" is the resolver's hard fallback when module metadata cannot be read.
    // Prefer explicit runtime/package markers in that edge case.
    if (!trimmed || trimmed === "0.0.0") {
        return undefined;
    }
    return trimmed;
}
function resolveVersionFromRuntimeSources(params) {
    const preferredCandidates = params.preference === "env-first"
        ? [params.env["OPENCLAW_VERSION"], params.runtimeVersion]
        : [params.runtimeVersion, params.env["OPENCLAW_VERSION"]];
    return (firstNonEmpty(...preferredCandidates, params.env["npm_package_version"]) ?? params.fallback);
}
export function resolveRuntimeServiceVersion(env = process.env, fallback = RUNTIME_SERVICE_VERSION_FALLBACK) {
    return resolveVersionFromRuntimeSources({
        env,
        runtimeVersion: resolveUsableRuntimeVersion(VERSION),
        fallback,
        preference: "env-first",
    });
}
// Loaded build provenance is immutable for a process. Resolve it once so a
// checkout update cannot change the identity reported by the running service.
const RUNTIME_SERVICE_BUILD_ID = readBuildIdFromBuildInfoForModuleUrl(import.meta.url);
const RUNTIME_SERVICE_COMMIT = resolveLoadedCommitHash({ moduleUrl: import.meta.url });
export function resolveRuntimeServiceBuildId() {
    return RUNTIME_SERVICE_BUILD_ID;
}
export function resolveRuntimeServiceCommit() {
    return RUNTIME_SERVICE_COMMIT;
}
export function resolveCompatibilityHostVersion(env = process.env, fallback = RUNTIME_SERVICE_VERSION_FALLBACK) {
    const explicitCompatibilityVersion = firstNonEmpty(env.OPENCLAW_COMPATIBILITY_HOST_VERSION);
    if (explicitCompatibilityVersion) {
        return explicitCompatibilityVersion;
    }
    return resolveVersionFromRuntimeSources({
        env,
        runtimeVersion: resolveUsableRuntimeVersion(VERSION),
        fallback,
        preference: env === process.env ? "runtime-first" : "env-first",
    });
}
// Single source of truth for the current OpenClaw version.
// - Embedded/bundled builds: bundled-version env var.
// - Dev/npm builds: package.json.
export const VERSION = resolveBinaryVersion({
    moduleUrl: import.meta.url,
    bundledVersion: process.env.OPENCLAW_BUNDLED_VERSION,
});
