/**
 * Path extraction for the apply_patch envelope grammar.
 * Used by pre-execution policy hooks that only need destination paths, not the
 * full strict patch parser.
 */
import path from "node:path";
import { extractApplyPatchTargets } from "./apply-patch-targets.js";
import { preserveAtPrefixedRelativePath, resolvePathFromInput } from "./path-policy.js";
import { resolveSandboxInputPath } from "./sandbox-paths.js";
/** Resolve a patch input through the same literal-@ policy used by execution. */
export async function resolveApplyPatchInputPath(raw, options = {}) {
    const cwd = options.cwd ?? options.sandbox?.root ?? process.cwd();
    const preserved = await preserveAtPrefixedRelativePath(raw, cwd, options.sandbox?.bridge, options.signal);
    if (!raw.startsWith("@") || preserved !== raw) {
        return preserved;
    }
    const referenced = raw.slice(1);
    return referenced === "~" || referenced.startsWith("~/") || referenced.startsWith("~\\")
        ? resolvePathFromInput(raw, cwd)
        : referenced;
}
function normalizePatchPath(raw, options = {}) {
    if (raw.length === 0) {
        return undefined;
    }
    const cwd = options.cwd ?? options.sandbox?.root ?? process.cwd();
    try {
        const filePath = preserveAtPrefixedRelativePath(raw, cwd);
        const resolved = options.sandbox
            ? options.sandbox.bridge.resolvePath({
                filePath,
                cwd,
            })
            : undefined;
        const normalized = path.normalize(resolved
            ? (resolved.hostPath ?? resolved.containerPath)
            : resolveSandboxInputPath(filePath, cwd));
        return normalized && normalized !== "." ? normalized : undefined;
    }
    catch {
        return undefined;
    }
}
function pushPath(target, seen, raw, options) {
    const normalized = normalizePatchPath(raw, options);
    if (!normalized) {
        return;
    }
    if (seen.has(normalized)) {
        return;
    }
    seen.add(normalized);
    target.push(normalized);
}
/**
 * Walk an apply_patch envelope and return every destination path found, in
 * the order they appear. Duplicates are de-duplicated (the same file may be
 * referenced multiple times within a single envelope). Returns `[]` for any
 * input that is not a recognised envelope.
 */
export function extractApplyPatchTargetPaths(input, options = {}) {
    const paths = [];
    const seen = new Set();
    for (const target of extractApplyPatchTargets(input)) {
        pushPath(paths, seen, target.path, options);
    }
    return paths;
}
/** Derive policy-visible paths using the asynchronous resolver used by execution. */
export async function extractResolvedApplyPatchTargetPaths(input, options = {}) {
    const paths = [];
    const seen = new Set();
    const cwd = options.cwd ?? options.sandbox?.root ?? process.cwd();
    for (const target of extractApplyPatchTargets(input)) {
        try {
            const filePath = await resolveApplyPatchInputPath(target.path, options);
            const resolved = options.sandbox?.bridge.resolvePath({ filePath, cwd });
            const normalized = resolved?.hostPath
                ? path.normalize(resolved.hostPath)
                : resolved
                    ? path.posix.normalize(resolved.containerPath)
                    : path.normalize(resolveSandboxInputPath(filePath, cwd));
            if (normalized && normalized !== "." && !seen.has(normalized)) {
                seen.add(normalized);
                paths.push(normalized);
            }
        }
        catch {
            options.signal?.throwIfAborted();
            // Derived paths are best-effort metadata; execution remains authoritative.
        }
    }
    return paths;
}
