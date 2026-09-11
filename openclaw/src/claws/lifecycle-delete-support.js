import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { coerceErrorMessage } from "@openclaw/normalization-core/error-coercion";
import { findOverlappingWorkspaceAgentIds } from "../agents/agent-delete-safety.js";
import { listAgentEntries, resolveAgentDir } from "../agents/agent-scope.js";
import { MAX_WORKSPACE_BOOTSTRAP_FILE_BYTES } from "../agents/workspace-bootstrap-read.js";
import { prepareLegacyWorkspaceStateReset, removeLegacyWorkspaceStateForReset, } from "../agents/workspace-legacy-state.js";
import { deleteWorkspaceState, prepareWorkspaceStateDeletion, readWorkspaceStateSnapshot, } from "../agents/workspace-state-store.js";
import { DEFAULT_BOOTSTRAP_FILENAME, resolveWorkspaceBootstrapStatus, } from "../agents/workspace.js";
import { pruneAgentConfig } from "../commands/agents.config.js";
import { moveToTrash } from "../commands/cleanup-utils.js";
import { resolveSessionTranscriptsDirForAgent } from "../config/sessions.js";
import { root as fsSafeRoot, FsSafeError } from "../infra/fs-safe.js";
import { unregisterOpenClawAgentDatabases } from "../state/openclaw-agent-db-registry.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { deleteCachedClawInstallSchemaVersion } from "./provenance-runtime-read.js";
export class ClawRemoveError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "ClawRemoveError";
    }
}
function clawStateTableExists(db, name) {
    return Boolean(db /* sqlite-allow-raw: schema probe for optional Claw state tables. */
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(name));
}
function rowToWorkspaceFile(row) {
    return {
        schemaVersion: row.schema_version,
        agentId: row.agent_id,
        workspace: row.workspace,
        path: row.target_path,
        sourcePath: row.source_path,
        contentDigest: row.content_digest,
        status: row.status,
        createdAtMs: Number(row.created_at_ms),
        updatedAtMs: Number(row.updated_at_ms),
    };
}
export function readAllClawWorkspaceFiles(options) {
    const database = openOpenClawStateDatabase(options);
    if (!clawStateTableExists(database.db, "claw_workspace_files")) {
        return [];
    }
    const rows = database.db /* sqlite-allow-raw: read-only Claw workspace-file orphan inventory. */
        .prepare(`SELECT schema_version, agent_id, workspace, target_path, source_path,
              content_digest, status, created_at_ms, updated_at_ms
         FROM claw_workspace_files
        ORDER BY agent_id, target_path`)
        .all();
    return rows.map(rowToWorkspaceFile);
}
export function synthesizeOrphanInstall(params) {
    const updatedAtMs = params.updatedAtMs ?? 0;
    return {
        schemaVersion: "openclaw.clawInstallRecord.v1",
        claw: {
            kind: "development",
            name: params.clawName ?? `orphan:${params.agentId}`,
            version: "0.0.0",
            packageRoot: "",
            manifestPath: "",
            integrityKind: "development-snapshot",
            integrity: "sha256:orphan",
            byteLength: 0,
        },
        manifestSchemaVersion: 1,
        planIntegrity: "sha256:orphan",
        agentId: params.agentId,
        workspace: params.workspace ?? "",
        agentConfigDigest: "sha256:missing",
        agentOwnedPaths: [],
        status: "partial",
        addedAtMs: updatedAtMs,
        updatedAtMs,
    };
}
export function deletionEffects(config, agentId, fallbackWorkspace = "") {
    const agent = listAgentEntries(config).find((candidate) => candidate.id === agentId);
    const pruned = pruneAgentConfig(config, agentId);
    const workspace = agent?.workspace ?? fallbackWorkspace;
    const agentDir = resolveAgentDir(config, agentId);
    const sessionsDir = resolveSessionTranscriptsDirForAgent(agentId);
    const workspaceSharedWith = workspace
        ? findOverlappingWorkspaceAgentIds(config, agentId, workspace)
        : [];
    return {
        pruned,
        workspace,
        agentDir,
        sessionsDir,
        workspaceSharedWith,
        workspaceRetained: workspaceSharedWith.length > 0,
    };
}
/** Inventories cron jobs that would retain a reference to a removed agent. */
export function readAttachedCronJobs(agentId, options) {
    const database = openOpenClawStateDatabase(options);
    if (!clawStateTableExists(database.db, "cron_jobs")) {
        return [];
    }
    return database.db /* sqlite-allow-raw: read-only cron references for Claw removal planning. */
        .prepare(`SELECT job_id AS id, name, enabled, agent_id AS agentId, owner_agent_id AS ownerAgentId
         FROM cron_jobs
        WHERE agent_id = ? OR owner_agent_id = ?
        ORDER BY job_id`)
        .all(agentId, agentId)
        .map((row) => {
        const value = row;
        return {
            id: value.id,
            name: value.name,
            enabled: value.enabled === 1,
            agentId: value.agentId,
            ownerAgentId: value.ownerAgentId,
        };
    });
}
/** Returns true when removing a workspace would discard anything outside Claw provenance. */
export async function workspaceContainsUntrackedEntries(workspaceRoot, trackedPaths) {
    const tracked = new Set(trackedPaths.map((entry) => path.normalize(entry)));
    const trackedDirectories = new Set();
    for (const trackedPath of tracked) {
        let parent = path.dirname(trackedPath);
        while (parent && parent !== ".") {
            trackedDirectories.add(parent);
            const next = path.dirname(parent);
            if (next === parent) {
                break;
            }
            parent = next;
        }
    }
    const walk = async (absoluteDir, relativeDir = "") => {
        const entries = await fs.readdir(absoluteDir, { withFileTypes: true });
        for (const entry of entries) {
            const relativeEntry = path.join(relativeDir, entry.name);
            if (entry.isDirectory() && !entry.isSymbolicLink()) {
                if (!trackedDirectories.has(path.normalize(relativeEntry))) {
                    return true;
                }
                if (await walk(path.join(absoluteDir, entry.name), relativeEntry)) {
                    return true;
                }
                continue;
            }
            if (!tracked.has(path.normalize(relativeEntry))) {
                return true;
            }
        }
        return false;
    };
    try {
        return await walk(workspaceRoot);
    }
    catch (error) {
        return error.code !== "ENOENT";
    }
}
/** Applies canonical post-config filesystem cleanup and reports every failed effect. */
export async function cleanupClawAgentFilesystem(params) {
    const errors = [];
    const trashPath = params.trashPath ?? moveToTrash;
    const workspaceSharedWith = params.targets.workspaceDir
        ? findOverlappingWorkspaceAgentIds(params.nextConfig, params.agentId, params.targets.workspaceDir)
        : [];
    if (params.targets.workspaceDir && !params.retainWorkspace && workspaceSharedWith.length === 0) {
        const legacyPlan = prepareLegacyWorkspaceStateReset(params.targets.workspaceDir);
        const statePlan = prepareWorkspaceStateDeletion(params.targets.workspaceDir);
        const workspaceRemoved = await trashPath(params.targets.workspaceDir, params.runtime);
        if (workspaceRemoved) {
            try {
                const legacyCleanup = await removeLegacyWorkspaceStateForReset(legacyPlan);
                for (const warning of legacyCleanup.warnings) {
                    params.runtime.log(warning);
                }
                deleteWorkspaceState(statePlan);
            }
            catch (error) {
                errors.push(coerceErrorMessage(error));
            }
        }
        else {
            errors.push(`Could not trash workspace ${params.targets.workspaceDir}.`);
        }
    }
    if (!(await trashPath(params.targets.agentDir, params.runtime))) {
        errors.push(`Could not trash agent state ${params.targets.agentDir}.`);
    }
    if (!(await trashPath(params.targets.sessionsDir, params.runtime))) {
        errors.push(`Could not trash session transcripts ${params.targets.sessionsDir}.`);
    }
    return errors;
}
export const clawRemoveQuietRuntime = {
    log: (..._args) => undefined,
    error: (..._args) => undefined,
    exit: (code) => {
        throw new Error(`Unexpected exit during Claw removal cleanup: ${code ?? 1}`);
    },
};
async function inspectDigestOwnedWorkspaceFile(record, maxBytes = 1024 * 1024) {
    try {
        const workspace = await fsSafeRoot(record.workspace, {
            hardlinks: "reject",
            maxBytes,
            symlinks: "reject",
        });
        if (!(await workspace.exists(record.path))) {
            return { state: "missing" };
        }
        const content = await workspace.readBytes(record.path, { maxBytes });
        const digest = `sha256:${createHash("sha256").update(content).digest("hex")}`;
        return {
            state: digest === record.contentDigest ? "unchanged" : "modified",
        };
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return { state: "missing" };
        }
        return {
            state: "unsafe",
            message: coerceErrorMessage(error),
        };
    }
}
export async function inspectClawWorkspaceFile(record) {
    return { ...record, ...(await inspectDigestOwnedWorkspaceFile(record)) };
}
export async function inspectClawBootstrap(install, options) {
    const nativeState = await resolveWorkspaceBootstrapStatus(install.workspace, options);
    const setupState = readWorkspaceStateSnapshot(install.workspace, options).setup;
    const base = {
        workspace: install.workspace,
        path: DEFAULT_BOOTSTRAP_FILENAME,
        ...install.bootstrap,
    };
    const nativeBootstrapConsumed = typeof setupState.setupCompletedAt === "string" ||
        typeof setupState.bootstrapSeededAt === "string";
    if (nativeState === "complete" && (!install.bootstrap || nativeBootstrapConsumed)) {
        return { ...base, state: "complete" };
    }
    if (!install.bootstrap) {
        return { ...base, state: nativeState };
    }
    const bootstrapSeedingPending = install.status === "pending" ||
        install.status === "partial" ||
        install.status === "workspace_ready";
    if (bootstrapSeedingPending) {
        try {
            await fs.lstat(install.workspace);
        }
        catch (error) {
            if (error.code === "ENOENT") {
                return { ...base, state: "missing" };
            }
        }
    }
    const inspected = await inspectDigestOwnedWorkspaceFile({
        workspace: install.workspace,
        path: DEFAULT_BOOTSTRAP_FILENAME,
        contentDigest: install.bootstrap.contentDigest,
    }, MAX_WORKSPACE_BOOTSTRAP_FILE_BYTES);
    if (inspected.state === "unchanged") {
        return { ...base, state: "pending" };
    }
    if (inspected.state === "modified" || inspected.state === "unsafe") {
        return {
            ...base,
            state: inspected.state,
            ...(inspected.message ? { message: inspected.message } : {}),
        };
    }
    if (bootstrapSeedingPending) {
        return { ...base, state: "missing" };
    }
    return { ...base, state: "unknown", message: "BOOTSTRAP.md disappeared during inspection." };
}
export async function removeClawWorkspaceFile(record, maxBytes = 1024 * 1024) {
    if (record.state === "missing") {
        return { path: record.path, action: "missing" };
    }
    if (record.state === "modified") {
        return { path: record.path, action: "retainedModified" };
    }
    try {
        const workspace = await fsSafeRoot(record.workspace, {
            hardlinks: "reject",
            maxBytes,
            symlinks: "reject",
        });
        if (!(await workspace.exists(record.path))) {
            return { path: record.path, action: "missing" };
        }
        const stagedPath = `${record.path}.openclaw-claw-remove-${randomUUID()}`;
        await workspace.move(record.path, stagedPath, { overwrite: false });
        const content = await workspace.readBytes(stagedPath, { maxBytes });
        const digest = `sha256:${createHash("sha256").update(content).digest("hex")}`;
        if (digest !== record.contentDigest) {
            await workspace.move(stagedPath, record.path, { overwrite: false });
            return { path: record.path, action: "retainedModified" };
        }
        await workspace.remove(stagedPath);
        return { path: record.path, action: "deleted" };
    }
    catch (error) {
        return {
            path: record.path,
            action: "error",
            message: error instanceof FsSafeError ? `${error.code}: ${error.message}` : String(error),
        };
    }
}
export function releaseClawRemoveRows(agentId, files, complete, completeDeletion, options) {
    if (complete) {
        // Keep the install record as the retry owner until database discovery is released.
        unregisterOpenClawAgentDatabases({ agentId, env: options.env });
    }
    runOpenClawStateWriteTransaction((database) => {
        const { db } = database;
        if (clawStateTableExists(db, "claw_workspace_files")) {
            for (const file of files.filter((candidate) => candidate.action !== "error")) {
                db /* sqlite-allow-raw: remove one owned Claw workspace-file row. */
                    .prepare("DELETE FROM claw_workspace_files WHERE agent_id = ? AND target_path = ?")
                    .run(agentId, file.path);
            }
        }
        // Partial removals keep both the journal fence and install retry owner intact.
        if (!complete) {
            return;
        }
        if (clawStateTableExists(db, "claw_package_refs")) {
            db /* sqlite-allow-raw: release package refs for a removed Claw agent. */
                .prepare("DELETE FROM claw_package_refs WHERE agent_id = ?")
                .run(agentId);
        }
        if (clawStateTableExists(db, "claw_installs")) {
            db /* sqlite-allow-raw: remove the completed Claw install owner row. */
                .prepare("DELETE FROM claw_installs WHERE agent_id = ?")
                .run(agentId);
        }
        // Complete removals release the fence and retry owner in the same transaction.
        completeDeletion(database);
    }, options);
    if (complete) {
        deleteCachedClawInstallSchemaVersion(agentId, options);
    }
}
