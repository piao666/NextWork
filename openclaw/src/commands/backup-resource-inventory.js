import fs from "node:fs/promises";
import path from "node:path";
import { hasErrnoCode } from "../infra/errno.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import { isPathWithin } from "./cleanup-utils.js";
const MANAGED_STATE_ROOTS = ["dev", "git", "npm", "npm-runtime", "tmp", "tools"];
async function listDefaultAgentTemporaryRoots(stateDir, agentRoots) {
    // Name-based scratch ownership belongs only to the shipped default layout;
    // a configured custom root keeps its durable tmp trees even when nested there.
    const customAgentRoots = agentRoots.filter(({ agentId, sourcePath }) => sourcePath !== path.join(stateDir, "agents", agentId, "agent"));
    const temporaryRoots = [];
    const visit = async (directoryPath) => {
        if (customAgentRoots.some(({ sourcePath }) => isPathWithin(directoryPath, sourcePath))) {
            return;
        }
        let entries;
        try {
            entries = await fs.readdir(directoryPath, { withFileTypes: true });
        }
        catch (error) {
            if (hasErrnoCode(error, "ENOENT") || hasErrnoCode(error, "ENOTDIR")) {
                return;
            }
            throw error;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) {
                continue;
            }
            const entryPath = path.join(directoryPath, entry.name);
            if (customAgentRoots.some(({ sourcePath }) => isPathWithin(entryPath, sourcePath))) {
                continue;
            }
            if (entry.name === "tmp" || entry.name === ".tmp") {
                temporaryRoots.push(entryPath);
                continue;
            }
            await visit(entryPath);
        }
    };
    let agentDirectories;
    try {
        agentDirectories = await fs.readdir(path.join(stateDir, "agents"), { withFileTypes: true });
    }
    catch (error) {
        if (hasErrnoCode(error, "ENOENT") || hasErrnoCode(error, "ENOTDIR")) {
            return temporaryRoots;
        }
        throw error;
    }
    for (const directory of agentDirectories) {
        if (directory.isDirectory()) {
            await visit(path.join(stateDir, "agents", directory.name, "agent"));
        }
    }
    return temporaryRoots;
}
/** Build the one immutable owner inventory used by backup planning and archive consumers. */
export async function createBackupResourceInventory(params) {
    const stateDir = path.resolve(params.stateDir);
    const agentRoots = Object.freeze(params.agentRoots.map((root) => Object.freeze({
        agentId: root.agentId,
        sourcePath: path.resolve(root.sourcePath),
        databasePath: path.resolve(root.databasePath),
    })));
    const protectedPathSet = new Set([
        path.resolve(params.configPath),
        resolveOpenClawStateSqlitePath({ ...process.env, OPENCLAW_STATE_DIR: stateDir }),
    ]);
    const regenerableRoots = [];
    const exclude = (kind, sourcePath) => {
        regenerableRoots.push({ kind, sourcePath: path.resolve(sourcePath) });
    };
    if (!params.onlyConfig) {
        protectedPathSet.add(path.resolve(params.oauthDir));
        for (const workspaceDir of params.workspaceDirs) {
            protectedPathSet.add(path.resolve(workspaceDir));
        }
        for (const root of agentRoots) {
            protectedPathSet.add(root.sourcePath);
            protectedPathSet.add(root.databasePath);
        }
        for (const root of MANAGED_STATE_ROOTS) {
            exclude("managed state", path.join(stateDir, root));
        }
        for (const temporaryRoot of await listDefaultAgentTemporaryRoots(stateDir, agentRoots)) {
            exclude("agent temporary files", temporaryRoot);
        }
        exclude("plugin skills", path.join(stateDir, "plugin-skills"));
        for (const resource of params.pluginResources) {
            const anchors = resource.scope === "state" ? [{ sourcePath: stateDir }] : agentRoots;
            for (const anchor of anchors) {
                const sourcePath = path.resolve(anchor.sourcePath, ...resource.relativePath.split("/"));
                if (!isPathWithin(sourcePath, anchor.sourcePath)) {
                    throw new Error(`Plugin ${resource.pluginId} backup resource escapes its ${resource.scope} root: ${resource.relativePath}`);
                }
                if (resource.disposition === "include") {
                    protectedPathSet.add(sourcePath);
                }
                else {
                    exclude("plugin resource", sourcePath);
                }
            }
        }
        for (const pluginRoot of params.pluginRoots) {
            exclude("plugin dependencies", path.join(pluginRoot, "node_modules"));
        }
    }
    const seenRegenerableRoots = new Set();
    const uniqueRegenerableRoots = Object.freeze(regenerableRoots
        .toSorted((left, right) => left.sourcePath.localeCompare(right.sourcePath) || left.kind.localeCompare(right.kind))
        .filter((resource) => {
        const key = `${resource.kind}\0${resource.sourcePath}`;
        if (seenRegenerableRoots.has(key)) {
            return false;
        }
        seenRegenerableRoots.add(key);
        return true;
    }));
    const protectedPaths = Object.freeze([...protectedPathSet].toSorted());
    const excludedPaths = Object.freeze(uniqueRegenerableRoots
        .map((resource) => resource.sourcePath)
        .toSorted((left, right) => right.length - left.length || left.localeCompare(right)));
    const isIncluded = (sourcePath) => {
        const candidate = path.resolve(sourcePath);
        const exclusion = excludedPaths.find((excludedPath) => isPathWithin(candidate, excludedPath));
        if (!exclusion) {
            return true;
        }
        // Broad state/agent roots cannot resurrect a narrower owner exclusion;
        // only an explicit include inside the excluded subtree overrides it.
        return protectedPaths.some((protectedPath) => isPathWithin(candidate, protectedPath) && isPathWithin(protectedPath, exclusion));
    };
    const isTraversable = (sourcePath) => {
        const candidate = path.resolve(sourcePath);
        return (isIncluded(candidate) ||
            protectedPaths.some((protectedPath) => isPathWithin(protectedPath, candidate)));
    };
    const isPackageContent = (sourcePath) => {
        const candidate = path.resolve(sourcePath);
        // Explicit config, workspace, agent, and plugin ownership may live inside
        // node_modules; keep both those paths and their traversal ancestors.
        if (protectedPaths.some((protectedPath) => isPathWithin(candidate, protectedPath) || isPathWithin(protectedPath, candidate))) {
            return false;
        }
        if (!isPathWithin(candidate, stateDir)) {
            return false;
        }
        const segments = path.relative(stateDir, candidate).split(path.sep);
        // Default-layout agent ids can themselves be node_modules. Preserve the
        // canonical database, its sidecars, and traversal ancestors as agent state.
        if (segments[0] === "agents" &&
            segments[1] &&
            (segments.length === 2 ||
                (segments[2] === "agent" &&
                    (segments.length === 3 ||
                        (segments.length === 4 &&
                            /^openclaw-agent\.sqlite(?:-wal|-shm|-journal)?$/u.test(segments[3] ?? "")))))) {
            return false;
        }
        return segments.includes("node_modules");
    };
    return Object.freeze({
        stateDir,
        agentRoots,
        regenerableRoots: uniqueRegenerableRoots,
        isIncluded,
        isTraversable,
        isPackageContent,
    });
}
