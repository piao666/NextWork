// Resolves trusted directories for safe-bin allowlist policy.
import fs from "node:fs";
import path from "node:path";
import { normalizeSortedUniqueStringEntries, sortUniqueStrings, uniqueStrings, } from "@openclaw/normalization-core/string-normalization";
// Keep defaults to OS-managed immutable bins only.
// User/package-manager bins must be opted in via tools.exec.safeBinTrustedDirs.
const DEFAULT_SAFE_BIN_TRUSTED_DIRS = ["/bin", "/usr/bin"];
let trustedSafeBinCache = null;
function swapAsciiCase(value) {
    return value.replace(/[A-Za-z]/g, (char) => {
        const lower = char.toLowerCase();
        return char === lower ? char.toUpperCase() : lower;
    });
}
function sameFsObject(a, b) {
    return a.dev === b.dev && a.ino === b.ino;
}
function pathCaseInsensitive(value) {
    let candidate = value;
    for (;;) {
        const swapped = swapAsciiCase(candidate);
        if (swapped !== candidate) {
            try {
                const original = fs.statSync(candidate);
                try {
                    const alternate = fs.statSync(swapped);
                    return sameFsObject(original, alternate);
                }
                catch {
                    return false;
                }
            }
            catch {
                // The compared path may not exist yet; probe the closest existing parent.
            }
        }
        const parent = path.dirname(candidate);
        if (parent === candidate) {
            return process.platform === "win32";
        }
        candidate = parent;
    }
}
function normalizeTrustComparisonPath(value) {
    const resolved = path.resolve(value);
    return pathCaseInsensitive(resolved) ? resolved.toLowerCase() : resolved;
}
function normalizeTrustedDir(value, forComparison = true) {
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    return forComparison ? normalizeTrustComparisonPath(trimmed) : path.resolve(trimmed);
}
export function normalizeTrustedSafeBinDirs(entries) {
    if (!Array.isArray(entries)) {
        return [];
    }
    const normalized = entries.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    return uniqueStrings(normalized);
}
function resolveTrustedSafeBinDirs(entries, forComparison = true) {
    const resolved = entries
        .map((entry) => normalizeTrustedDir(entry, forComparison))
        .filter((entry) => Boolean(entry));
    return sortUniqueStrings(resolved);
}
function hasPathSelector(value) {
    return value.includes("/") || value.includes("\\");
}
function isExecutableSafeBinFile(value) {
    try {
        const stats = fs.statSync(value);
        if (!stats.isFile()) {
            return false;
        }
        if (process.platform === "win32") {
            return true;
        }
        fs.accessSync(value, fs.constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
function resolveTrustedSafeBinTargetDirs(entries, safeBins, forComparison = true) {
    const dirs = [];
    const bins = Array.from(new Set(safeBins.map((entry) => entry.trim()).filter((entry) => entry && !hasPathSelector(entry)))).toSorted();
    if (bins.length === 0) {
        return dirs;
    }
    for (const entry of normalizeTrustedSafeBinDirs(entries)) {
        const dir = path.resolve(entry);
        for (const bin of bins) {
            const candidate = path.join(dir, bin);
            if (!isExecutableSafeBinFile(candidate)) {
                continue;
            }
            try {
                const targetDir = path.dirname(fs.realpathSync(candidate));
                const normalized = normalizeTrustedDir(targetDir, forComparison);
                if (normalized) {
                    dirs.push(normalized);
                }
            }
            catch {
                // Missing binaries are resolved normally at command time.
            }
        }
    }
    return sortUniqueStrings(dirs);
}
function buildTrustedSafeBinCacheKey(entries, safeBins, targetDirs) {
    const dirsKey = resolveTrustedSafeBinDirs(normalizeTrustedSafeBinDirs(entries)).join("\u0001");
    const binsKey = normalizeSortedUniqueStringEntries(safeBins).join("\u0001");
    const targetDirsKey = targetDirs.join("\u0001");
    return `${dirsKey}\u0002${binsKey}\u0002${targetDirsKey}`;
}
export function getTrustedSafeBinDirs(params = {}) {
    const baseDirs = params.baseDirs ?? DEFAULT_SAFE_BIN_TRUSTED_DIRS;
    const extraDirs = params.extraDirs ?? [];
    const safeBins = params.safeBins ?? [];
    const entries = [
        ...normalizeTrustedSafeBinDirs(baseDirs),
        ...normalizeTrustedSafeBinDirs(extraDirs),
    ];
    const targetDirs = resolveTrustedSafeBinTargetDirs(entries, safeBins);
    const key = buildTrustedSafeBinCacheKey(entries, safeBins, targetDirs);
    if (!params.refresh && trustedSafeBinCache?.key === key) {
        return trustedSafeBinCache.dirs;
    }
    const dirs = new Set([...resolveTrustedSafeBinDirs(entries), ...targetDirs]);
    trustedSafeBinCache = { key, dirs };
    return dirs;
}
export function isTrustedSafeBinPath(params) {
    const trustedDirs = params.trustedDirs ?? getTrustedSafeBinDirs();
    const resolvedDir = normalizeTrustComparisonPath(path.dirname(path.resolve(params.resolvedPath)));
    return trustedDirs.has(resolvedDir);
}
export function listWritableExplicitTrustedSafeBinDirs(entries) {
    if (process.platform === "win32") {
        return [];
    }
    const resolved = resolveTrustedSafeBinDirs(normalizeTrustedSafeBinDirs(entries), false);
    const hits = [];
    for (const dir of resolved) {
        let stat;
        try {
            stat = fs.statSync(dir);
        }
        catch {
            continue;
        }
        if (!stat.isDirectory()) {
            continue;
        }
        const mode = stat.mode & 0o777;
        const groupWritable = (mode & 0o020) !== 0;
        const worldWritable = (mode & 0o002) !== 0;
        if (!groupWritable && !worldWritable) {
            continue;
        }
        hits.push({ dir, groupWritable, worldWritable });
    }
    return hits;
}
