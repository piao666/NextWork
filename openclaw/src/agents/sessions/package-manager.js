/**
 * Session package/resource manager.
 *
 * Resolves extension, skill, prompt, and theme sources from npm, git, local paths, and project manifests.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { minimatch } from "minimatch";
import { isDefaultStateDir } from "../../config/paths.js";
import { isPathInside } from "../../infra/path-guards.js";
import { addIgnoreRules, normalizeNativePathSeparators, } from "../../shared/ignore-rules.js";
import { CONFIG_DIR_NAME } from "../config.js";
import { parseGitUrl } from "../utils/git.js";
import { canonicalizePath, isLocalPath } from "../utils/paths.js";
/**
 * Compute a numeric precedence rank for a resource based on its metadata.
 * Lower rank = higher precedence. Used to sort resolved resources so that
 * name-collision resolution ("first wins") produces the correct outcome.
 *
 * Precedence (highest to lowest):
 *   0  project + settings entry (source: "local", scope: "project")
 *   1  project + auto-discovered (source: "auto", scope: "project")
 *   2  user + settings entry (source: "local", scope: "user")
 *   3  user + auto-discovered (source: "auto", scope: "user")
 *   4  package resource (origin: "package")
 */
function resourcePrecedenceRank(m) {
    if (m.origin === "package") {
        return 4;
    }
    const scopeBase = m.scope === "project" ? 0 : 2;
    return scopeBase + (m.source === "local" ? 0 : 1);
}
const RESOURCE_TYPES = ["extensions", "skills", "prompts", "themes"];
const FILE_PATTERNS = {
    extensions: /\.(ts|js)$/,
    skills: /\.md$/,
    prompts: /\.md$/,
    themes: /\.json$/,
};
function getHomeDir() {
    return process.env.HOME || homedir();
}
function getAgentResourceTempDir(agentDir) {
    const tempDir = join(agentDir, "tmp", "resources");
    // Temporary packages can contain executable code, so other local users must not modify them.
    mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    chmodSync(tempDir, 0o700);
    return tempDir;
}
function isPattern(s) {
    return (s.startsWith("!") ||
        s.startsWith("+") ||
        s.startsWith("-") ||
        s.includes("*") ||
        s.includes("?"));
}
function isOverridePattern(s) {
    return s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
}
function hasGlobPattern(s) {
    return s.includes("*") || s.includes("?");
}
function splitPatterns(entries) {
    const plain = [];
    const patterns = [];
    for (const entry of entries) {
        if (isPattern(entry)) {
            patterns.push(entry);
        }
        else {
            plain.push(entry);
        }
    }
    return { plain, patterns };
}
function collectFiles(dir, filePattern, skipNodeModules = true, ignoreMatcher, rootDir) {
    const files = [];
    if (!existsSync(dir)) {
        return files;
    }
    const root = rootDir ?? dir;
    const ig = ignoreMatcher
        ? addIgnoreRules(dir, root, ignoreMatcher, { ignoreCase: true })
        : addIgnoreRules(dir, root);
    try {
        const entries = readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name.startsWith(".")) {
                continue;
            }
            if (skipNodeModules && entry.name === "node_modules") {
                continue;
            }
            const fullPath = join(dir, entry.name);
            let isDir = entry.isDirectory();
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    const stats = statSync(fullPath);
                    isDir = stats.isDirectory();
                    isFile = stats.isFile();
                }
                catch {
                    continue;
                }
            }
            const relPath = normalizeNativePathSeparators(relative(root, fullPath));
            const ignorePath = isDir ? `${relPath}/` : relPath;
            if (ig.ignores(ignorePath)) {
                continue;
            }
            if (isDir) {
                files.push(...collectFiles(fullPath, filePattern, skipNodeModules, ig, root));
            }
            else if (isFile && filePattern.test(entry.name)) {
                files.push(fullPath);
            }
        }
    }
    catch {
        // Ignore errors
    }
    return files;
}
function collectSkillEntries(dir, mode, ignoreMatcher, rootDir) {
    const entries = [];
    if (!existsSync(dir)) {
        return entries;
    }
    const root = rootDir ?? dir;
    const ig = ignoreMatcher
        ? addIgnoreRules(dir, root, ignoreMatcher, { ignoreCase: true })
        : addIgnoreRules(dir, root);
    try {
        const dirEntries = readdirSync(dir, { withFileTypes: true });
        for (const entry of dirEntries) {
            if (entry.name !== "SKILL.md") {
                continue;
            }
            const fullPath = join(dir, entry.name);
            if (!isRealPathWithinRoot(root, fullPath)) {
                continue;
            }
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    isFile = statSync(fullPath).isFile();
                }
                catch {
                    continue;
                }
            }
            const relPath = normalizeNativePathSeparators(relative(root, fullPath));
            if (isFile && !ig.ignores(relPath)) {
                entries.push(fullPath);
                return entries;
            }
        }
        for (const entry of dirEntries) {
            if (entry.name.startsWith(".")) {
                continue;
            }
            if (entry.name === "node_modules") {
                continue;
            }
            const fullPath = join(dir, entry.name);
            if (!isRealPathWithinRoot(root, fullPath)) {
                continue;
            }
            let isDir = entry.isDirectory();
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    const stats = statSync(fullPath);
                    isDir = stats.isDirectory();
                    isFile = stats.isFile();
                }
                catch {
                    continue;
                }
            }
            const relPath = normalizeNativePathSeparators(relative(root, fullPath));
            if (mode === "openclaw" &&
                dir === root &&
                isFile &&
                entry.name.endsWith(".md") &&
                !ig.ignores(relPath)) {
                entries.push(fullPath);
                continue;
            }
            if (!isDir) {
                continue;
            }
            if (ig.ignores(`${relPath}/`)) {
                continue;
            }
            entries.push(...collectSkillEntries(fullPath, mode, ig, root));
        }
    }
    catch {
        // Ignore errors
    }
    return entries;
}
function collectAutoSkillEntries(dir, mode) {
    return collectSkillEntries(dir, mode);
}
function findGitRepoRoot(startDir) {
    let dir = resolve(startDir);
    while (true) {
        if (existsSync(join(dir, ".git"))) {
            return dir;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            return null;
        }
        dir = parent;
    }
}
function collectAncestorAgentsSkillDirs(startDir) {
    const skillDirs = [];
    const resolvedStartDir = resolve(startDir);
    const gitRepoRoot = findGitRepoRoot(resolvedStartDir);
    let dir = resolvedStartDir;
    while (true) {
        skillDirs.push(join(dir, ".agents", "skills"));
        if (gitRepoRoot && dir === gitRepoRoot) {
            break;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return skillDirs;
}
function collectTopLevelAutoResourceEntries(dir, resourceType) {
    const entries = [];
    if (!existsSync(dir)) {
        return entries;
    }
    const ig = addIgnoreRules(dir, dir);
    try {
        const dirEntries = readdirSync(dir, { withFileTypes: true });
        for (const entry of dirEntries) {
            if (entry.name.startsWith(".")) {
                continue;
            }
            if (entry.name === "node_modules") {
                continue;
            }
            const fullPath = join(dir, entry.name);
            if (!isRealPathWithinRoot(dir, fullPath)) {
                continue;
            }
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    isFile = statSync(fullPath).isFile();
                }
                catch {
                    continue;
                }
            }
            const relPath = normalizeNativePathSeparators(relative(dir, fullPath));
            if (ig.ignores(relPath)) {
                continue;
            }
            if (isFile && FILE_PATTERNS[resourceType].test(entry.name)) {
                entries.push(fullPath);
            }
        }
    }
    catch {
        // Ignore errors
    }
    return entries;
}
function readResourceManifestFile(packageJsonPath) {
    try {
        const content = readFileSync(packageJsonPath, "utf-8");
        const pkg = JSON.parse(content);
        return pkg.openclaw ?? null;
    }
    catch {
        return null;
    }
}
function resolveExtensionEntries(dir, rootDir = dir) {
    const packageJsonPath = join(dir, "package.json");
    if (existsSync(packageJsonPath)) {
        const manifest = readResourceManifestFile(packageJsonPath);
        if (manifest?.extensions?.length) {
            const entries = [];
            for (const extPath of manifest.extensions) {
                const resolvedExtPath = resolve(dir, extPath);
                if (existsSync(resolvedExtPath) && isRealPathWithinRoot(rootDir, resolvedExtPath)) {
                    entries.push(resolvedExtPath);
                }
            }
            if (entries.length > 0) {
                return entries;
            }
        }
    }
    const indexTs = join(dir, "index.ts");
    const indexJs = join(dir, "index.js");
    if (existsSync(indexTs) && isRealPathWithinRoot(rootDir, indexTs)) {
        return [indexTs];
    }
    if (existsSync(indexJs) && isRealPathWithinRoot(rootDir, indexJs)) {
        return [indexJs];
    }
    return null;
}
function collectAutoExtensionEntries(dir) {
    const entries = [];
    if (!existsSync(dir)) {
        return entries;
    }
    // First check if this directory itself has explicit extension entries (package.json or index)
    const rootEntries = resolveExtensionEntries(dir);
    if (rootEntries) {
        return rootEntries;
    }
    // Otherwise, discover extensions from directory contents
    const ig = addIgnoreRules(dir, dir);
    try {
        const dirEntries = readdirSync(dir, { withFileTypes: true });
        for (const entry of dirEntries) {
            if (entry.name.startsWith(".")) {
                continue;
            }
            if (entry.name === "node_modules") {
                continue;
            }
            const fullPath = join(dir, entry.name);
            if (!isRealPathWithinRoot(dir, fullPath)) {
                continue;
            }
            let isDir = entry.isDirectory();
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    const stats = statSync(fullPath);
                    isDir = stats.isDirectory();
                    isFile = stats.isFile();
                }
                catch {
                    continue;
                }
            }
            const relPath = normalizeNativePathSeparators(relative(dir, fullPath));
            const ignorePath = isDir ? `${relPath}/` : relPath;
            if (ig.ignores(ignorePath)) {
                continue;
            }
            if (isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
                entries.push(fullPath);
            }
            else if (isDir) {
                const resolvedEntries = resolveExtensionEntries(fullPath, dir);
                if (resolvedEntries) {
                    entries.push(...resolvedEntries);
                }
            }
        }
    }
    catch {
        // Ignore errors
    }
    return entries;
}
/**
 * Collect resource files from a directory based on resource type.
 * Extensions use smart discovery (index.ts in subdirs), others use recursive collection.
 */
function collectResourceFiles(dir, resourceType) {
    if (resourceType === "skills") {
        return collectSkillEntries(dir, "openclaw");
    }
    if (resourceType === "extensions") {
        return collectAutoExtensionEntries(dir);
    }
    return collectFiles(dir, FILE_PATTERNS[resourceType]);
}
const AUTO_RESOURCE_COLLECTORS = {
    extensions: collectAutoExtensionEntries,
    skills: (dir) => collectAutoSkillEntries(dir, "openclaw"),
    prompts: (dir) => collectTopLevelAutoResourceEntries(dir, "prompts"),
    themes: (dir) => collectTopLevelAutoResourceEntries(dir, "themes"),
};
function resolveRealPathIfPossible(path) {
    try {
        return realpathSync.native(path);
    }
    catch {
        return resolve(path);
    }
}
function isRealPathWithinRoot(root, candidate) {
    return isPathInside(resolveRealPathIfPossible(resolve(root)), resolveRealPathIfPossible(candidate));
}
function getMatchCandidates(filePath, baseDir, includeNames) {
    const name = basename(filePath);
    const candidates = [
        normalizeNativePathSeparators(relative(baseDir, filePath)),
        normalizeNativePathSeparators(filePath),
    ];
    if (includeNames) {
        candidates.push(name);
    }
    if (name === "SKILL.md") {
        const parentDir = dirname(filePath);
        candidates.push(normalizeNativePathSeparators(relative(baseDir, parentDir)), normalizeNativePathSeparators(parentDir));
        if (includeNames) {
            candidates.push(basename(parentDir));
        }
    }
    return candidates;
}
function matchesAnyPattern(filePath, patterns, baseDir) {
    const candidates = getMatchCandidates(filePath, baseDir, true);
    return patterns.some((pattern) => minimatch.match(candidates, normalizeNativePathSeparators(pattern)).length > 0);
}
function normalizeExactPattern(pattern) {
    const normalized = pattern.startsWith("./") || pattern.startsWith(".\\") ? pattern.slice(2) : pattern;
    return normalizeNativePathSeparators(normalized);
}
function matchesAnyExactPattern(filePath, patterns, baseDir) {
    const candidates = new Set(getMatchCandidates(filePath, baseDir, false));
    return patterns.some((pattern) => candidates.has(normalizeExactPattern(pattern)));
}
function isEnabledByOverrides(filePath, patterns, baseDir) {
    return applyPatterns([filePath], patterns.filter(isOverridePattern), baseDir).has(filePath);
}
/**
 * Apply patterns to paths and return a Set of enabled paths.
 * Pattern types:
 * - Plain patterns: include matching paths
 * - `!pattern`: exclude matching paths
 * - `+path`: force-include exact path (overrides exclusions)
 * - `-path`: force-exclude exact path (overrides force-includes)
 */
function applyPatterns(allPaths, patterns, baseDir) {
    const includes = [];
    const excludes = [];
    const forceIncludes = [];
    const forceExcludes = [];
    for (const p of patterns) {
        if (p.startsWith("+")) {
            forceIncludes.push(p.slice(1));
        }
        else if (p.startsWith("-")) {
            forceExcludes.push(p.slice(1));
        }
        else if (p.startsWith("!")) {
            excludes.push(p.slice(1));
        }
        else {
            includes.push(p);
        }
    }
    // Step 1: Apply includes (or all if no includes)
    let result;
    if (includes.length === 0) {
        result = [...allPaths];
    }
    else {
        result = allPaths.filter((filePath) => matchesAnyPattern(filePath, includes, baseDir));
    }
    // Step 2: Apply excludes
    if (excludes.length > 0) {
        result = result.filter((filePath) => !matchesAnyPattern(filePath, excludes, baseDir));
    }
    // Step 3: Force-include (add back from allPaths, overriding exclusions)
    if (forceIncludes.length > 0) {
        for (const filePath of allPaths) {
            if (!result.includes(filePath) && matchesAnyExactPattern(filePath, forceIncludes, baseDir)) {
                result.push(filePath);
            }
        }
    }
    // Step 4: Force-exclude (remove even if included or force-included)
    if (forceExcludes.length > 0) {
        result = result.filter((filePath) => !matchesAnyExactPattern(filePath, forceExcludes, baseDir));
    }
    return new Set(result);
}
function getPackageFilter(pkg) {
    if (typeof pkg === "string") {
        return undefined;
    }
    return RESOURCE_TYPES.some((resourceType) => pkg[resourceType] !== undefined) ? pkg : undefined;
}
export class DefaultPackageManager {
    cwd;
    agentDir;
    settingsManager;
    constructor(options) {
        this.cwd = options.cwd;
        this.agentDir = options.agentDir;
        this.settingsManager = options.settingsManager;
    }
    async resolve(onMissing) {
        const accumulator = this.createAccumulator();
        const globalSettings = this.settingsManager.getGlobalSettings();
        const projectSettings = this.settingsManager.getProjectSettings();
        // Collect all packages with scope (project first so cwd resources win collisions)
        const allPackages = [];
        for (const pkg of projectSettings.packages ?? []) {
            allPackages.push({ pkg, scope: "project" });
        }
        for (const pkg of globalSettings.packages ?? []) {
            allPackages.push({ pkg, scope: "user" });
        }
        // Dedupe: project scope wins over global for same package identity
        const packageSources = this.dedupePackages(allPackages);
        await this.resolvePackageSources(packageSources, accumulator, onMissing);
        const globalBaseDir = this.agentDir;
        const projectBaseDir = join(this.cwd, CONFIG_DIR_NAME);
        const localScopes = [
            { scope: "project", settings: projectSettings, baseDir: projectBaseDir },
            { scope: "user", settings: globalSettings, baseDir: globalBaseDir },
        ];
        for (const resourceType of RESOURCE_TYPES) {
            for (const { scope, settings, baseDir } of localScopes) {
                this.resolveLocalEntries(settings[resourceType] ?? [], resourceType, accumulator[resourceType], { source: "local", scope, origin: "top-level" }, baseDir);
            }
        }
        this.addAutoDiscoveredResources(accumulator, globalSettings, projectSettings, globalBaseDir, projectBaseDir);
        return this.toResolvedPaths(accumulator);
    }
    async resolveExtensionSources(sources, options) {
        const accumulator = this.createAccumulator();
        const scope = options?.temporary
            ? "temporary"
            : options?.local
                ? "project"
                : "user";
        const packageSources = sources.map((source) => ({ pkg: source, scope }));
        await this.resolvePackageSources(packageSources, accumulator);
        return this.toResolvedPaths(accumulator);
    }
    async resolvePackageSources(sources, accumulator, onMissing) {
        for (const { pkg, scope } of sources) {
            const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
            const filter = getPackageFilter(pkg);
            const parsed = this.parseSource(sourceStr);
            const metadata = { source: sourceStr, scope, origin: "package" };
            const target = this.resolvePackageTarget(parsed, scope);
            if (!target) {
                continue;
            }
            if (target.kind === "missing") {
                if (onMissing && (await onMissing(sourceStr)) === "error") {
                    throw new Error(`Missing source: ${sourceStr}`);
                }
                continue;
            }
            metadata.baseDir = target.baseDir;
            if (target.kind === "file") {
                this.addResource(accumulator.extensions, target.path, metadata, this.isExtensionEnabled(target.path, filter?.extensions, target.baseDir));
                continue;
            }
            const hasPackageLayout = this.collectPackageResources(target.path, accumulator, filter, metadata);
            if (parsed.type === "local" && !hasPackageLayout) {
                this.addResource(accumulator.extensions, target.path, metadata, this.isExtensionEnabled(target.path, filter?.extensions, target.baseDir));
            }
        }
    }
    resolvePackageTarget(source, scope) {
        if (source.type === "npm") {
            const path = this.getNpmInstallPath(source, scope);
            return !existsSync(path) ||
                (source.pinned && !this.installedNpmMatchesPinnedVersion(source, path))
                ? { kind: "missing" }
                : { kind: "directory", path, baseDir: path };
        }
        if (source.type === "git") {
            const path = this.getGitInstallPath(source, scope);
            return existsSync(path) ? { kind: "directory", path, baseDir: path } : { kind: "missing" };
        }
        const path = this.resolvePathFromBase(source.path, this.getBaseDirForScope(scope));
        if (!existsSync(path)) {
            return { kind: "missing" };
        }
        try {
            const stats = statSync(path);
            if (stats.isFile()) {
                return { kind: "file", path, baseDir: dirname(path) };
            }
            if (stats.isDirectory()) {
                return { kind: "directory", path, baseDir: path };
            }
        }
        catch { }
        return undefined;
    }
    isExtensionEnabled(path, patterns, baseDir) {
        if (patterns === undefined) {
            return true;
        }
        return patterns.length > 0 && applyPatterns([path], patterns, baseDir).has(path);
    }
    parseSource(source) {
        if (source.startsWith("npm:")) {
            const spec = source.slice("npm:".length).trim();
            const { name, version } = this.parseNpmSpec(spec);
            return {
                type: "npm",
                spec,
                name,
                pinned: Boolean(version),
            };
        }
        if (isLocalPath(source)) {
            return { type: "local", path: source };
        }
        // Try parsing as git URL
        const gitParsed = parseGitUrl(source);
        if (gitParsed) {
            return gitParsed;
        }
        return { type: "local", path: source };
    }
    installedNpmMatchesPinnedVersion(source, installedPath) {
        const installedVersion = this.getInstalledNpmVersion(installedPath);
        if (!installedVersion) {
            return false;
        }
        const { version: pinnedVersion } = this.parseNpmSpec(source.spec);
        if (!pinnedVersion) {
            return true;
        }
        return installedVersion === pinnedVersion;
    }
    getInstalledNpmVersion(installedPath) {
        const packageJsonPath = join(installedPath, "package.json");
        if (!existsSync(packageJsonPath)) {
            return undefined;
        }
        try {
            const content = readFileSync(packageJsonPath, "utf-8");
            const pkg = JSON.parse(content);
            return pkg.version;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Get a unique identity for a package, ignoring version/ref.
     * Used to detect when the same package is in both global and project settings.
     * For git packages, uses normalized host/path to ensure SSH and HTTPS URLs
     * for the same repository are treated as identical.
     */
    getPackageIdentity(source, scope) {
        const parsed = this.parseSource(source);
        if (parsed.type === "npm") {
            return `npm:${parsed.name}`;
        }
        if (parsed.type === "git") {
            // Use host/path for identity to normalize SSH and HTTPS
            return `git:${parsed.host}/${parsed.path}`;
        }
        if (scope) {
            const baseDir = this.getBaseDirForScope(scope);
            return `local:${this.resolvePathFromBase(parsed.path, baseDir)}`;
        }
        return `local:${this.resolvePath(parsed.path)}`;
    }
    /**
     * Dedupe packages: if same package identity appears in both global and project,
     * keep only the project one (project wins).
     */
    dedupePackages(packages) {
        const seen = new Map();
        for (const entry of packages) {
            const sourceStr = typeof entry.pkg === "string" ? entry.pkg : entry.pkg.source;
            const identity = this.getPackageIdentity(sourceStr, entry.scope);
            const existing = seen.get(identity);
            if (!existing) {
                seen.set(identity, entry);
            }
            else if (entry.scope === "project" && existing.scope === "user") {
                // Project wins over user
                seen.set(identity, entry);
            }
            // If existing is project and new is global, keep existing (project)
            // If both are same scope, keep first one
        }
        return Array.from(seen.values());
    }
    parseNpmSpec(spec) {
        const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
        if (!match) {
            return { name: spec };
        }
        const name = match[1] ?? spec;
        const version = match[2];
        return { name, version };
    }
    getNpmInstallPath(source, scope) {
        if (scope === "temporary") {
            return join(this.getTemporaryDir("npm"), "node_modules", source.name);
        }
        if (scope === "project") {
            return join(this.cwd, CONFIG_DIR_NAME, "npm", "node_modules", source.name);
        }
        return join(this.agentDir, "npm", "node_modules", source.name);
    }
    getGitInstallPath(source, scope) {
        if (scope === "temporary") {
            return this.getTemporaryDir(`git-${source.host}`, source.path);
        }
        if (scope === "project") {
            return join(this.cwd, CONFIG_DIR_NAME, "git", source.host, source.path);
        }
        return join(this.agentDir, "git", source.host, source.path);
    }
    getTemporaryDir(prefix, suffix) {
        const hash = createHash("sha256")
            .update(`${prefix}-${suffix ?? ""}`)
            .digest("hex")
            .slice(0, 8);
        return join(getAgentResourceTempDir(this.agentDir), prefix, hash, suffix ?? "");
    }
    getBaseDirForScope(scope) {
        if (scope === "project") {
            return join(this.cwd, CONFIG_DIR_NAME);
        }
        if (scope === "user") {
            return this.agentDir;
        }
        return this.cwd;
    }
    resolvePath(input) {
        const trimmed = input.trim();
        if (trimmed === "~") {
            return getHomeDir();
        }
        if (trimmed.startsWith("~/")) {
            return join(getHomeDir(), trimmed.slice(2));
        }
        if (trimmed.startsWith("~")) {
            return join(getHomeDir(), trimmed.slice(1));
        }
        return resolve(this.cwd, trimmed);
    }
    resolvePathFromBase(input, baseDir) {
        const trimmed = input.trim();
        if (trimmed === "~") {
            return getHomeDir();
        }
        if (trimmed.startsWith("~/")) {
            return join(getHomeDir(), trimmed.slice(2));
        }
        if (trimmed.startsWith("~")) {
            return join(getHomeDir(), trimmed.slice(1));
        }
        return resolve(baseDir, trimmed);
    }
    collectPackageResources(packageRoot, accumulator, filter, metadata) {
        const manifest = readResourceManifestFile(join(packageRoot, "package.json"));
        const hasPackageLayout = manifest !== null || RESOURCE_TYPES.some((type) => existsSync(join(packageRoot, type)));
        for (const resourceType of RESOURCE_TYPES) {
            const patterns = filter?.[resourceType];
            const target = accumulator[resourceType];
            if (patterns !== undefined) {
                this.applyPackageFilter(packageRoot, patterns, resourceType, target, metadata);
                continue;
            }
            const entries = manifest?.[resourceType];
            if (manifest !== null && (!filter || entries !== undefined)) {
                this.addManifestEntries(entries, packageRoot, resourceType, target, metadata);
                continue;
            }
            const dir = join(packageRoot, resourceType);
            if (existsSync(dir)) {
                for (const path of this.collectConventionResourceFiles(packageRoot, resourceType)) {
                    this.addResource(target, path, metadata, true);
                }
            }
        }
        return hasPackageLayout;
    }
    applyPackageFilter(packageRoot, userPatterns, resourceType, target, metadata) {
        const allFiles = this.collectManifestFiles(packageRoot, resourceType);
        if (userPatterns.length === 0) {
            // Empty array explicitly disables all resources of this type
            for (const f of allFiles) {
                this.addResource(target, f, metadata, false);
            }
            return;
        }
        // Apply user patterns
        const enabledByUser = applyPatterns(allFiles, userPatterns, packageRoot);
        for (const f of allFiles) {
            const enabled = enabledByUser.has(f);
            this.addResource(target, f, metadata, enabled);
        }
    }
    collectManifestFiles(packageRoot, resourceType) {
        const manifest = readResourceManifestFile(join(packageRoot, "package.json"));
        const entries = manifest?.[resourceType];
        if (entries && entries.length > 0) {
            const allFiles = this.collectFilesFromManifestEntries(entries, packageRoot, resourceType);
            const manifestPatterns = entries.filter(isOverridePattern);
            return Array.from(manifestPatterns.length > 0
                ? applyPatterns(allFiles, manifestPatterns, packageRoot)
                : new Set(allFiles));
        }
        return this.collectConventionResourceFiles(packageRoot, resourceType);
    }
    collectConventionResourceFiles(packageRoot, resourceType) {
        const conventionDir = join(packageRoot, resourceType);
        if (!existsSync(conventionDir)) {
            return [];
        }
        return this.filterManifestResourcePaths(collectResourceFiles(conventionDir, resourceType), packageRoot);
    }
    addManifestEntries(entries, root, resourceType, target, metadata) {
        if (!entries) {
            return;
        }
        const allFiles = this.collectFilesFromManifestEntries(entries, root, resourceType);
        const patterns = entries.filter(isOverridePattern);
        const enabledPaths = applyPatterns(allFiles, patterns, root);
        for (const f of allFiles) {
            if (enabledPaths.has(f)) {
                this.addResource(target, f, metadata, true);
            }
        }
    }
    collectFilesFromManifestEntries(entries, root, resourceType) {
        const sourceEntries = entries.filter((entry) => !isOverridePattern(entry));
        const resolved = sourceEntries.flatMap((entry) => {
            if (!hasGlobPattern(entry)) {
                return [resolve(root, entry)];
            }
            // The supported Node floor has stable fs globbing; its defaults exclude
            // hidden paths and retain directories, matching package manifests.
            return globSync(entry, { cwd: root }).map((match) => resolve(root, match));
        });
        return this.collectFilesFromPaths(this.filterManifestResourcePaths(resolved, root), resourceType);
    }
    filterManifestResourcePaths(paths, root) {
        const resolvedRoot = resolve(root);
        const realRoot = resolveRealPathIfPossible(resolvedRoot);
        return paths.filter((path) => {
            const resolvedPath = resolve(path);
            if (!isPathInside(resolvedRoot, resolvedPath)) {
                return false;
            }
            return isPathInside(realRoot, resolveRealPathIfPossible(resolvedPath));
        });
    }
    resolveLocalEntries(entries, resourceType, target, metadata, baseDir) {
        if (entries.length === 0) {
            return;
        }
        // Collect all files from plain entries (non-pattern entries)
        const { plain, patterns } = splitPatterns(entries);
        const resolvedPlain = plain.map((p) => this.resolvePathFromBase(p, baseDir));
        const allFiles = this.collectFilesFromPaths(resolvedPlain, resourceType);
        // Determine which files are enabled based on patterns
        const enabledPaths = applyPatterns(allFiles, patterns, baseDir);
        // Add all files with their enabled state
        for (const f of allFiles) {
            this.addResource(target, f, metadata, enabledPaths.has(f));
        }
    }
    addAutoDiscoveredResources(accumulator, globalSettings, projectSettings, globalBaseDir, projectBaseDir) {
        const userAgentsSkillsDir = join(getHomeDir(), ".agents", "skills");
        const projectAgentsSkillDirs = collectAncestorAgentsSkillDirs(this.cwd).filter((dir) => resolve(dir) !== resolve(userAgentsSkillsDir));
        const addScopeResources = (options) => {
            const metadata = {
                source: "auto",
                scope: options.scope,
                origin: "top-level",
                baseDir: options.baseDir,
            };
            const addResources = (resourceType, paths, resourceMetadata = metadata, patternBaseDir = options.baseDir) => {
                for (const path of paths) {
                    this.addResource(accumulator[resourceType], path, resourceMetadata, isEnabledByOverrides(path, options.settings[resourceType] ?? [], patternBaseDir));
                }
            };
            for (const resourceType of RESOURCE_TYPES) {
                addResources(resourceType, AUTO_RESOURCE_COLLECTORS[resourceType](join(options.baseDir, resourceType)));
                if (resourceType !== "skills") {
                    continue;
                }
                // .agents roots use different traversal and pattern bases; flattening them
                // into the ordinary skill directory would weaken containment and overrides.
                for (const skillsDir of options.agentsSkillDirs) {
                    const agentsBaseDir = dirname(skillsDir);
                    addResources("skills", collectAutoSkillEntries(skillsDir, "agents"), { ...metadata, baseDir: agentsBaseDir }, agentsBaseDir);
                }
            }
        };
        addScopeResources({
            scope: "project",
            settings: projectSettings,
            baseDir: projectBaseDir,
            agentsSkillDirs: projectAgentsSkillDirs,
        });
        addScopeResources({
            scope: "user",
            settings: globalSettings,
            baseDir: globalBaseDir,
            // Home-scoped personal skills belong only to the default install.
            agentsSkillDirs: isDefaultStateDir() ? [userAgentsSkillsDir] : [],
        });
    }
    collectFilesFromPaths(paths, resourceType) {
        const files = [];
        for (const p of paths) {
            if (!existsSync(p)) {
                continue;
            }
            try {
                const stats = statSync(p);
                if (stats.isFile()) {
                    files.push(p);
                }
                else if (stats.isDirectory()) {
                    files.push(...collectResourceFiles(p, resourceType));
                }
            }
            catch {
                // Ignore errors
            }
        }
        return files;
    }
    addResource(map, path, metadata, enabled) {
        if (!path) {
            return;
        }
        if (!map.has(path)) {
            map.set(path, { metadata, enabled });
        }
    }
    createAccumulator() {
        return {
            extensions: new Map(),
            skills: new Map(),
            prompts: new Map(),
            themes: new Map(),
        };
    }
    toResolvedPaths(accumulator) {
        const mapToResolved = (entries) => {
            const resolved = Array.from(entries.entries()).map(([path, { metadata, enabled }]) => ({
                path,
                enabled,
                metadata,
            }));
            resolved.sort((a, b) => resourcePrecedenceRank(a.metadata) - resourcePrecedenceRank(b.metadata));
            const seen = new Set();
            return resolved.filter((entry) => {
                const canonicalPath = canonicalizePath(entry.path);
                if (seen.has(canonicalPath)) {
                    return false;
                }
                seen.add(canonicalPath);
                return true;
            });
        };
        return {
            extensions: mapToResolved(accumulator.extensions),
            skills: mapToResolved(accumulator.skills),
            prompts: mapToResolved(accumulator.prompts),
            themes: mapToResolved(accumulator.themes),
        };
    }
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
