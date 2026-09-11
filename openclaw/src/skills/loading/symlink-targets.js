// Shared helpers for config-trusted skill symlink targets.
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { safeRealpathSync } from "../../infra/boundary-path.js";
import { isPathInside } from "../../infra/path-guards.js";
import { resolveUserPath } from "../../utils.js";
export function resolveAllowedSkillSymlinkTargetRealPaths(config) {
    const rawTargets = config?.skills?.load?.allowSymlinkTargets ?? [];
    const targetPaths = rawTargets
        .map((dir) => normalizeOptionalString(dir) ?? "")
        .filter(Boolean)
        .map((dir) => safeRealpathSync(resolveUserPath(dir)))
        .filter((dir) => Boolean(dir));
    return uniqueStrings(targetPaths);
}
export function findContainingAllowedSkillSymlinkTarget(rootRealPaths, candidateRealPath) {
    const resolvedCandidate = path.resolve(candidateRealPath);
    for (const rootRealPath of rootRealPaths) {
        const resolvedRoot = path.resolve(rootRealPath);
        if (isPathInside(resolvedRoot, resolvedCandidate)) {
            return resolvedRoot;
        }
    }
    return null;
}
export const tryRealpath = safeRealpathSync;
