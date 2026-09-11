// Managed proxy TLS helpers resolve and load CA trust only for HTTPS forward
// proxies that OpenClaw owns or inherited from a parent process.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { formatErrorMessage } from "../../errors.js";
function normalizeOptionalPath(value) {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
}
function isHttpsProxyUrl(value) {
    if (!value) {
        return false;
    }
    try {
        return new URL(value).protocol === "https:";
    }
    catch {
        return false;
    }
}
/** Resolves the configured managed proxy CA file, with env/CLI override first. */
function resolveManagedProxyCaFile(params) {
    return (normalizeOptionalPath(params.caFileOverride) ??
        normalizeOptionalPath(params.config?.tls?.caFile));
}
/** Returns a CA file only for HTTPS proxy URLs; HTTP proxies do not need TLS trust. */
export function resolveManagedProxyCaFileForUrl(params) {
    if (!isHttpsProxyUrl(params.proxyUrl)) {
        return undefined;
    }
    return resolveManagedProxyCaFile({
        config: params.config,
        caFileOverride: params.caFileOverride,
    });
}
/** Loads managed proxy TLS options asynchronously for startup paths. */
export async function loadManagedProxyTlsOptions(caFile) {
    if (!caFile) {
        return undefined;
    }
    try {
        return { ca: await readFile(caFile, "utf8") };
    }
    catch (err) {
        throw new Error(`proxy CA file could not be read (${caFile}): ${formatErrorMessage(err)}`, {
            cause: err,
        });
    }
}
/** Loads managed proxy TLS options synchronously for inherited child-process routing. */
export function loadManagedProxyTlsOptionsSync(caFile) {
    if (!caFile) {
        return undefined;
    }
    try {
        return { ca: readFileSync(caFile, "utf8") };
    }
    catch (err) {
        throw new Error(`proxy CA file could not be read (${caFile}): ${formatErrorMessage(err)}`, {
            cause: err,
        });
    }
}
