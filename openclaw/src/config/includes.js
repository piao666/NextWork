/**
 * Config includes: $include directive for modular configs
 *
 * @example
 * ```json5
 * {
 *   "$include": "./base.json5",           // single file
 *   "$include": ["./a.json5", "./b.json5"] // merge multiple
 * }
 * ```
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { canUseRootFileOpen, openRootFileSync } from "../infra/boundary-file-read.js";
import { resolvePathViaExistingAncestorSync } from "../infra/boundary-path.js";
import { mergeDeep as mergeDeepValues } from "../infra/deep-merge.js";
import { isMissingPathError } from "../infra/errno.js";
import { isPathInside } from "../security/scan-paths.js";
import { isPlainObject } from "../utils.js";
import { parseJsonWithJson5Fallback } from "../utils/parse-json-compat.js";
export const INCLUDE_KEY = "$include";
export const MAX_INCLUDE_DEPTH = 10;
const MAX_INCLUDE_FILE_BYTES = 2 * 1024 * 1024;
/** Maximum length for $include path and resolved path (CWE-22 hardening). */
const MAX_INCLUDE_PATH_LENGTH = 4096;
export function hashConfigIncludeRaw(raw) {
    const hash = crypto.createHash("sha256");
    if (raw === null) {
        hash.update("missing");
    }
    else {
        hash.update("present\0");
        hash.update(raw, "utf-8");
    }
    return hash.digest("hex");
}
/** Resolve an include write target through its current ancestors and allowed roots. */
export function resolveConfigIncludeWritePath(params) {
    const resolvedPath = path.normalize(path.resolve(params.includePath));
    const roots = [path.dirname(params.configPath), ...(params.allowedRoots ?? [])]
        .filter((root) => path.isAbsolute(root))
        .map((root) => path.normalize(root));
    if (!roots.some((root) => isPathInside(root, resolvedPath))) {
        throw new ConfigIncludeError(`Include write path escapes config directory: ${params.includePath}`, params.includePath);
    }
    const canonicalPath = path.normalize(resolvePathViaExistingAncestorSync(resolvedPath));
    const realRoots = roots.map((root) => path.normalize(safeRealpath(root)));
    if (!realRoots.some((root) => isPathInside(root, canonicalPath))) {
        throw new ConfigIncludeError(`Include write path resolves outside config directory (symlink): ${params.includePath}`, params.includePath);
    }
    return canonicalPath;
}
// ============================================================================
// Errors
// ============================================================================
export class ConfigIncludeError extends Error {
    includePath;
    cause;
    constructor(message, includePath, cause) {
        super(message);
        this.includePath = includePath;
        this.cause = cause;
        this.name = "ConfigIncludeError";
    }
}
export class CircularIncludeError extends ConfigIncludeError {
    chain;
    constructor(chain) {
        super(`Circular include detected: ${chain.join(" -> ")}`, expectDefined(chain[chain.length - 1], "chain entry at chain.length 1"));
        this.chain = chain;
        this.name = "CircularIncludeError";
    }
}
// ============================================================================
// Utilities
// ============================================================================
/** Deep merge: arrays concatenate, objects merge recursively, primitives: source wins */
function deepMerge(target, source) {
    return mergeDeepValues(target, source, { arrays: "concat", undefinedValues: "replace" });
}
// ============================================================================
// Include Resolver Class
// ============================================================================
class IncludeProcessor {
    basePath;
    resolver;
    boundary;
    rootProjectionKeys;
    visited = new Set();
    depth = 0;
    constructor(basePath, resolver, boundary, rootProjectionKeys) {
        this.basePath = basePath;
        this.resolver = resolver;
        this.boundary = boundary;
        this.rootProjectionKeys = rootProjectionKeys;
        this.visited.add(path.normalize(basePath));
    }
    get rootDir() {
        return this.boundary.configRoot.rootDir;
    }
    process(obj, logicalPath = []) {
        if (Array.isArray(obj)) {
            return obj.map((item, index) => this.process(item, [...logicalPath, String(index)]));
        }
        if (!isPlainObject(obj)) {
            return obj;
        }
        if (!(INCLUDE_KEY in obj)) {
            return this.processObject(obj, logicalPath);
        }
        return this.processInclude(obj, logicalPath);
    }
    processObject(obj, logicalPath) {
        const result = {};
        for (const [key, value] of Object.entries(obj)) {
            if (logicalPath.length === 0 &&
                this.rootProjectionKeys &&
                !this.rootProjectionKeys.has(key)) {
                continue;
            }
            result[key] = this.process(value, [...logicalPath, key]);
        }
        return result;
    }
    processInclude(obj, logicalPath) {
        const includeValue = obj[INCLUDE_KEY];
        const otherKeys = Object.keys(obj).filter((key) => key !== INCLUDE_KEY &&
            (logicalPath.length > 0 || !this.rootProjectionKeys || this.rootProjectionKeys.has(key)));
        const resolved = this.resolveInclude(includeValue, logicalPath);
        const included = resolved.value;
        this.resolver.onIncludeResolved?.({
            path: [...logicalPath],
            value: included,
            kind: Array.isArray(includeValue) ? "multiple" : "single",
            hasSiblingOverrides: otherKeys.length > 0,
            ...(resolved.targetPath ? { targetPath: resolved.targetPath } : {}),
            ...(resolved.targetPaths ? { targetPaths: resolved.targetPaths } : {}),
        });
        if (otherKeys.length === 0) {
            return included;
        }
        if (!isPlainObject(included)) {
            throw new ConfigIncludeError("Sibling keys require included content to be an object", typeof includeValue === "string" ? includeValue : INCLUDE_KEY);
        }
        // Merge included content with sibling keys
        const rest = {};
        for (const key of otherKeys) {
            rest[key] = this.process(obj[key], [...logicalPath, key]);
        }
        return deepMerge(included, rest);
    }
    resolveInclude(value, logicalPath) {
        if (typeof value === "string") {
            return this.loadFile(value, logicalPath);
        }
        if (Array.isArray(value)) {
            const resolvedEntries = value.map((item) => {
                if (typeof item !== "string") {
                    throw new ConfigIncludeError(`Invalid $include array item: expected string, got ${typeof item}`, String(item));
                }
                return this.loadFile(item, logicalPath);
            });
            const merged = resolvedEntries.reduce((current, entry) => deepMerge(current, entry.value), {});
            return {
                value: merged,
                targetPaths: resolvedEntries.map((entry) => entry.targetPath),
            };
        }
        throw new ConfigIncludeError(`Invalid $include value: expected string or array of strings, got ${typeof value}`, String(value));
    }
    loadFile(includePath, logicalPath) {
        const { resolvedPath, root } = this.resolvePath(includePath);
        this.checkCircular(resolvedPath);
        this.checkDepth(includePath);
        const raw = this.readFile(includePath, resolvedPath, root);
        const parsed = this.parseFile(includePath, resolvedPath, raw);
        return {
            value: this.processNested(resolvedPath, parsed, logicalPath),
            targetPath: resolvedPath,
        };
    }
    resolvePath(includePath) {
        if (includePath.includes("\0")) {
            throw new ConfigIncludeError("Include path must not contain null bytes", includePath);
        }
        if (includePath.length >= MAX_INCLUDE_PATH_LENGTH) {
            throw new ConfigIncludeError(`Include path exceeds maximum length (${MAX_INCLUDE_PATH_LENGTH} characters)`, includePath);
        }
        const configDir = path.dirname(this.basePath);
        const resolved = path.isAbsolute(includePath)
            ? includePath
            : path.resolve(configDir, includePath);
        const normalized = path.normalize(resolved);
        if (normalized.length >= MAX_INCLUDE_PATH_LENGTH) {
            throw new ConfigIncludeError(`Resolved include path exceeds maximum length (${MAX_INCLUDE_PATH_LENGTH} characters)`, includePath);
        }
        // SECURITY: Reject paths outside the config directory and any caller-allowed
        // roots (CWE-22: Path Traversal). Allowed roots come from
        // OPENCLAW_INCLUDE_ROOTS and let operators opt into shared include trees
        // without weakening the default lock-down.
        const lexicalMatch = this.findContainingRoot(normalized, "rootDir");
        if (!lexicalMatch) {
            throw new ConfigIncludeError(`Include path escapes config directory: ${includePath} (root: ${this.rootDir})`, includePath);
        }
        this.resolver.onLexicalPath?.(normalized);
        // SECURITY: Resolve symlinks and re-validate to prevent symlink bypass.
        // The realpath may legitimately land in a different allowed root than the
        // lexical path (e.g. config dir contains a symlink into an allowed root),
        // so we recheck across all roots rather than pinning to the lexical match.
        try {
            const real = fs.realpathSync(normalized);
            const realMatch = this.findContainingRoot(real, "rootRealDir");
            if (!realMatch) {
                throw new ConfigIncludeError(`Include path resolves outside config directory (symlink): ${includePath} (root: ${this.rootDir})`, includePath);
            }
            return { resolvedPath: normalized, root: realMatch };
        }
        catch (err) {
            if (err instanceof ConfigIncludeError) {
                throw err;
            }
            if (isMissingPathError(err)) {
                // File doesn't exist yet - lexical containment check above is sufficient.
                return { resolvedPath: normalized, root: lexicalMatch };
            }
            throw new ConfigIncludeError(`Failed to resolve include file realpath: ${includePath} (resolved: ${normalized})`, includePath, err instanceof Error ? err : undefined);
        }
    }
    findContainingRoot(candidate, field) {
        if (isPathInside(this.boundary.configRoot[field], candidate)) {
            return this.boundary.configRoot;
        }
        for (const root of this.boundary.allowedRoots) {
            if (isPathInside(root[field], candidate)) {
                return root;
            }
        }
        return null;
    }
    checkCircular(resolvedPath) {
        if (this.visited.has(resolvedPath)) {
            throw new CircularIncludeError([...this.visited, resolvedPath]);
        }
    }
    checkDepth(includePath) {
        if (this.depth >= MAX_INCLUDE_DEPTH) {
            throw new ConfigIncludeError(`Maximum include depth (${MAX_INCLUDE_DEPTH}) exceeded at: ${includePath}`, includePath);
        }
    }
    readFile(includePath, resolvedPath, root) {
        try {
            if (this.resolver.readFileWithGuards) {
                // This guard revalidates the opened file against root.rootRealDir, so
                // symlink swaps between resolvePath() and read are rejected at open time.
                return this.resolver.readFileWithGuards({
                    includePath,
                    resolvedPath,
                    rootRealDir: root.rootRealDir,
                });
            }
            return this.resolver.readFile(resolvedPath);
        }
        catch (err) {
            if (err instanceof ConfigIncludeError) {
                throw err;
            }
            throw new ConfigIncludeError(`Failed to read include file: ${includePath} (resolved: ${resolvedPath})`, includePath, err instanceof Error ? err : undefined);
        }
    }
    parseFile(includePath, resolvedPath, raw) {
        try {
            return this.resolver.parseJson(raw);
        }
        catch (err) {
            throw new ConfigIncludeError(`Failed to parse include file: ${includePath} (resolved: ${resolvedPath})`, includePath, err instanceof Error ? err : undefined);
        }
    }
    processNested(resolvedPath, parsed, logicalPath) {
        const nested = new IncludeProcessor(resolvedPath, this.resolver, this.boundary, this.rootProjectionKeys);
        nested.visited = new Set([...this.visited, resolvedPath]);
        nested.depth = this.depth + 1;
        return nested.process(parsed, logicalPath);
    }
}
function safeRealpath(target) {
    try {
        return fs.realpathSync(target);
    }
    catch {
        return target;
    }
}
/** Capture the lexical and canonical include roots once for a resolver traversal. */
function createConfigIncludeBoundary(configPath, allowedRoots = []) {
    const configRootDir = path.normalize(path.dirname(configPath));
    return {
        configRoot: {
            rootDir: configRootDir,
            rootRealDir: path.normalize(safeRealpath(configRootDir)),
        },
        allowedRoots: allowedRoots
            .filter((entry) => typeof entry === "string" && entry.length > 0 && path.isAbsolute(entry))
            .map((entry) => {
            const rootDir = path.normalize(entry);
            return { rootDir, rootRealDir: path.normalize(safeRealpath(rootDir)) };
        }),
    };
}
export function readConfigIncludeFileWithGuards(params) {
    const ioFs = params.ioFs ?? fs;
    const maxBytes = params.maxBytes ?? MAX_INCLUDE_FILE_BYTES;
    if (!canUseRootFileOpen(ioFs)) {
        const raw = ioFs.readFileSync(params.resolvedPath, "utf-8");
        try {
            params.onResolvedPath?.(path.normalize(ioFs.realpathSync(params.resolvedPath)));
        }
        catch {
            // The guarded read succeeded; target tracking is best-effort on reduced fs shims.
        }
        return raw;
    }
    const opened = openRootFileSync({
        absolutePath: params.resolvedPath,
        rootPath: params.rootRealDir,
        rootRealPath: params.rootRealDir,
        boundaryLabel: "config directory",
        skipLexicalRootCheck: true,
        // Operator-authored config may symlink include files; fs-safe 0.5.2
        // rejects symlinks by default, but the include resolution session owns
        // the root policy and the pinned open keeps type/hardlink/byte checks.
        rejectSymlinks: false,
        maxBytes,
        ioFs,
    });
    if (!opened.ok) {
        if (opened.reason === "validation") {
            throw new ConfigIncludeError(`Include file failed security checks (regular file, max ${maxBytes} bytes, no hardlinks): ${params.includePath}`, params.includePath);
        }
        throw new ConfigIncludeError(`Failed to read include file: ${params.includePath} (resolved: ${params.resolvedPath})`, params.includePath, opened.error instanceof Error ? opened.error : undefined);
    }
    try {
        const raw = ioFs.readFileSync(opened.fd, "utf-8");
        params.onResolvedPath?.(path.normalize(opened.path));
        return raw;
    }
    finally {
        ioFs.closeSync(opened.fd);
    }
}
// ============================================================================
// Public API
// ============================================================================
const defaultResolver = {
    readFile: (p) => fs.readFileSync(p, "utf-8"),
    readFileWithGuards: ({ includePath, resolvedPath, rootRealDir }) => readConfigIncludeFileWithGuards({ includePath, resolvedPath, rootRealDir }),
    parseJson: parseJsonWithJson5Fallback,
};
function resolveConfigIncludesWithinBoundary(obj, configPath, resolver, boundary, rootProjectionKeys) {
    return new IncludeProcessor(configPath, resolver, boundary, rootProjectionKeys).process(obj);
}
/**
 * Creates a resolver that shares one immutable root snapshot across independent
 * include resolutions. Used when callers must isolate malformed sibling graphs.
 */
export function createConfigIncludeResolutionSession(configPath, allowedRoots = []) {
    const boundary = createConfigIncludeBoundary(configPath, allowedRoots);
    return (obj, basePath, resolver = defaultResolver) => resolveConfigIncludesWithinBoundary(obj, basePath, resolver, boundary);
}
/**
 * Resolves all $include directives in a parsed config object.
 */
export function resolveConfigIncludes(obj, configPath, resolver = defaultResolver, options = {}) {
    const boundary = createConfigIncludeBoundary(configPath, options.allowedRoots ?? []);
    return resolveConfigIncludesWithinBoundary(obj, configPath, resolver, boundary);
}
/**
 * Resolves one top-level config field through the canonical include graph while
 * leaving unrelated top-level branches untouched. Early bootstrap readers use
 * this when a malformed sibling must not hide an independently valid setting.
 */
export function resolveConfigIncludesForTopLevelKey(obj, configPath, key, resolver = defaultResolver, options = {}) {
    const boundary = createConfigIncludeBoundary(configPath, options.allowedRoots ?? []);
    return resolveConfigIncludesWithinBoundary(obj, configPath, resolver, boundary, new Set([key]));
}
