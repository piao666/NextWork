/** Selects built plugin artifacts without importing active runtime state. */
import path from "node:path";
import { pluginCacheExistsSync, pluginCacheRealpathSync } from "./plugin-cache-files.js";
import { getPluginCacheRoot } from "./plugin-cache.js";
function rewriteBundledRuntimeArtifactRelativePath(relativePath) {
    return relativePath.replace(/\.[^.]+$/u, ".js");
}
function listPackageLocalRuntimeArtifactOutputExtensions(sourceExt) {
    switch (sourceExt) {
        case ".mts":
        case ".mjs":
            return [".mjs", ".js", ".cjs"];
        case ".cts":
        case ".cjs":
            return [".cjs", ".js", ".mjs"];
        default:
            return [".js", ".mjs", ".cjs"];
    }
}
function listPackageLocalRuntimeArtifactRelativePathBases(relativePath) {
    const ext = path.extname(relativePath).toLowerCase();
    const withoutExt = ext ? relativePath.slice(0, -ext.length) : relativePath;
    if (!withoutExt.startsWith(`src${path.sep}`) && !withoutExt.startsWith("src/")) {
        return [withoutExt];
    }
    return [withoutExt.slice(4), withoutExt];
}
function listPackageLocalDistRuntimeArtifactRelativePaths(relativePath) {
    const ext = path.extname(relativePath).toLowerCase();
    const candidates = new Set();
    for (const base of listPackageLocalRuntimeArtifactRelativePathBases(relativePath)) {
        for (const outputExt of listPackageLocalRuntimeArtifactOutputExtensions(ext)) {
            candidates.add(`${base}${outputExt}`);
        }
    }
    return [...candidates];
}
function shouldPreferPackageLocalDistRuntimeArtifact(source) {
    switch (path.extname(source).toLowerCase()) {
        case ".ts":
        case ".tsx":
        case ".mts":
        case ".cts":
            return true;
        default:
            return false;
    }
}
function resolvePackageLocalDistRuntimeArtifact(params) {
    const relativeSource = path.relative(params.rootDir, params.source);
    if (!shouldPreferPackageLocalDistRuntimeArtifact(relativeSource) ||
        relativeSource === "" ||
        relativeSource.startsWith("..") ||
        path.isAbsolute(relativeSource)) {
        return null;
    }
    const artifactRoot = path.join(params.rootDir, "dist");
    for (const artifactRelativePath of listPackageLocalDistRuntimeArtifactRelativePaths(relativeSource)) {
        const artifactSource = path.join(artifactRoot, artifactRelativePath);
        if (pluginCacheExistsSync(artifactSource)) {
            return pluginCacheRealpathSync(artifactSource) ?? path.resolve(artifactSource);
        }
    }
    return null;
}
function resolvePreferredBundledRootArtifactFromCanonicalPaths(params) {
    const { rootDir, source } = params;
    const sourceExternal = params.packageManifest?.build?.bundledDist === false;
    const extensionsDir = path.dirname(rootDir);
    if (path.basename(extensionsDir) !== "extensions") {
        return { source, rootDir };
    }
    const packageRoot = path.dirname(extensionsDir);
    if (path.basename(packageRoot) === "dist" || path.basename(packageRoot) === "dist-runtime") {
        return { source, rootDir };
    }
    const relativeSource = path.relative(rootDir, source);
    if (relativeSource === "" || relativeSource.startsWith("..") || path.isAbsolute(relativeSource)) {
        return { source, rootDir };
    }
    const artifactRelativePath = rewriteBundledRuntimeArtifactRelativePath(relativeSource);
    // Source-external packaging can replace the flat root build while leaving its
    // staging wrapper behind, so only bundled artifacts may fall back to dist-runtime.
    for (const artifactRootName of sourceExternal ? ["dist"] : ["dist-runtime", "dist"]) {
        const artifactRoot = path.join(packageRoot, artifactRootName, "extensions", path.basename(rootDir));
        const artifactSource = path.join(artifactRoot, artifactRelativePath);
        if (pluginCacheExistsSync(artifactSource)) {
            return {
                source: pluginCacheRealpathSync(artifactSource) ?? path.resolve(artifactSource),
                rootDir: pluginCacheRealpathSync(artifactRoot) ?? path.resolve(artifactRoot),
            };
        }
    }
    return { source, rootDir };
}
/** Selects the lifecycle-owned root build for one bundled source artifact. */
export function resolvePreferredBundledRootArtifact(params) {
    const artifacts = getPluginCacheRoot(params.rootDir).runtimeArtifacts;
    const key = JSON.stringify([
        "bundled-root",
        params.source,
        params.packageManifest?.build?.bundledDist,
    ]);
    const cached = artifacts.get(key);
    if (cached) {
        return cached;
    }
    const resolved = resolvePreferredBundledRootArtifactFromCanonicalPaths({
        source: pluginCacheRealpathSync(params.source) ?? path.resolve(params.source),
        rootDir: pluginCacheRealpathSync(params.rootDir) ?? path.resolve(params.rootDir),
        packageManifest: params.packageManifest,
    });
    artifacts.set(key, resolved);
    return resolved;
}
/** Applies source, package-local, and root-build preference without runtime memo state. */
export function resolvePreferredBuiltRuntimeArtifact(params) {
    // The stateful resolver canonicalizes both paths before memo-key construction.
    const { rootDir, source } = params;
    if (!params.preferBuiltPluginArtifacts) {
        return { source, rootDir };
    }
    if (params.origin !== "bundled") {
        const artifactSource = resolvePackageLocalDistRuntimeArtifact({ source, rootDir });
        return artifactSource ? { source: artifactSource, rootDir } : { source, rootDir };
    }
    // Source-external plugins keep source authoritative over package-local output;
    // only the lifecycle-owned canonical root build may replace that pair.
    const sourceExternal = params.packageManifest?.build?.bundledDist === false;
    const packageLocalArtifactSource = sourceExternal
        ? null
        : resolvePackageLocalDistRuntimeArtifact({ source, rootDir });
    if (packageLocalArtifactSource) {
        return { source: packageLocalArtifactSource, rootDir };
    }
    return resolvePreferredBundledRootArtifactFromCanonicalPaths({
        source,
        rootDir,
        packageManifest: params.packageManifest,
    });
}
