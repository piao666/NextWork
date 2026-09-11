// Skill path helpers keep prompt and diagnostic paths compact without changing their meaning.
import os from "node:os";
import path from "node:path";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { resolveOsHomeDir } from "../../infra/home-dir.js";
import { isPathInside } from "../../infra/path-guards.js";
import { resolveConfigDir } from "../../utils.js";
import { tryRealpath } from "./symlink-targets.js";
/** Resolve the effective user home used by skill discovery. */
export function resolveSkillsUserHomeDir() {
    return resolveOsHomeDir(process.env, os.homedir);
}
function resolveNativeUserHomeDir() {
    try {
        return path.resolve(os.homedir());
    }
    catch {
        return undefined;
    }
}
function resolveCompactHomePrefixes() {
    const homes = [resolveSkillsUserHomeDir(), resolveNativeUserHomeDir()].filter((home) => Boolean(home));
    const resolvedHomes = homes.map((home) => path.resolve(home));
    const realHomes = resolvedHomes
        .map((home) => tryRealpath(home))
        .filter((home) => Boolean(home));
    return uniqueStrings([...resolvedHomes, ...realHomes]).toSorted((a, b) => b.length - a.length);
}
/** Compact prompt-facing skill paths while preserving managed paths that `~` cannot reach. */
export function compactPromptSkills(skills) {
    const homes = resolveCompactHomePrefixes();
    if (homes.length === 0) {
        return skills;
    }
    const preservedRoots = resolvePreservedPromptSkillPathRoots();
    const tildeRoots = resolvePromptTildeRoots();
    return skills.map((skill) => ({
        ...skill,
        filePath: shouldPreservePromptSkillPath(skill.filePath, preservedRoots, tildeRoots)
            ? skill.filePath
            : compactHomePath(skill.filePath, homes),
    }));
}
function resolvePreservedPromptSkillPathRoots() {
    const configDir = resolveConfigDir();
    const promptSkillDirs = [
        path.resolve(configDir, "skills"),
        path.resolve(configDir, "plugin-skills"),
    ];
    const realPromptSkillDirs = promptSkillDirs
        .map((dir) => tryRealpath(dir))
        .filter((dir) => Boolean(dir));
    return uniqueStrings([...promptSkillDirs, ...realPromptSkillDirs]);
}
function resolvePromptTildeRoots() {
    const nativeHome = resolveNativeUserHomeDir();
    if (!nativeHome) {
        return [];
    }
    const resolvedNativeHome = path.resolve(nativeHome);
    if (isContainerStateHomeWherePromptTildeEscapes(resolvedNativeHome)) {
        return [];
    }
    const realNativeHome = tryRealpath(resolvedNativeHome);
    return uniqueStrings([resolvedNativeHome, ...(realNativeHome ? [realNativeHome] : [])]);
}
function isContainerStateHomeWherePromptTildeEscapes(home) {
    const configDir = path.resolve(resolveConfigDir());
    return (home === "/data" &&
        (configDir === "/data/.openclaw" || isPathInside("/data/.openclaw", configDir)));
}
function shouldPreservePromptSkillPath(filePath, roots, tildeRoots) {
    const resolvedFilePath = path.resolve(filePath);
    const isManagedPromptSkillPath = roots.some((root) => resolvedFilePath === root || isPathInside(root, resolvedFilePath));
    if (!isManagedPromptSkillPath) {
        return false;
    }
    return !tildeRoots.some((root) => resolvedFilePath === root || isPathInside(root, resolvedFilePath));
}
function compactHomePath(filePath, homes) {
    for (const home of homes) {
        for (const prefix of compactHomePrefixesForHome(home)) {
            if (filePath.startsWith(prefix)) {
                return "~/" + normalizeCompactedSkillPath(filePath.slice(prefix.length), prefix);
            }
        }
    }
    return filePath;
}
function compactHomePrefixesForHome(home) {
    const prefixes = [home.endsWith(path.sep) ? home : home + path.sep];
    if (home.includes("\\") && !home.endsWith("\\")) {
        prefixes.push(home + "\\");
    }
    return prefixes;
}
function normalizeCompactedSkillPath(filePath, matchedHomePrefix) {
    return matchedHomePrefix.includes("\\") ? filePath.replace(/\\/g, "/") : filePath;
}
/** Compact a skill path for console diagnostics. */
export function compactSkillPath(filePath) {
    return compactHomePath(filePath, resolveCompactHomePrefixes());
}
