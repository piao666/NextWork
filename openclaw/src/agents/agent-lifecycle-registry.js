import crypto from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { normalizeAgentId } from "../routing/session-key.js";
import { resolveGlobalMap } from "../shared/global-singleton.js";
import { beginAgentDeletionJournal, claimCompletedAgentDeletionJournal, completeAgentDeletionJournal, readAgentDeletionJournal, removeAgentDeletionJournal, updateAgentDeletionJournalDatabasePaths, updateAgentDeletionJournalCleanupPaths, } from "../state/agent-deletion-journal.js";
import { readAgentProvenance } from "../state/agent-provenance.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import { resolveAgentConfig } from "./agent-scope-config.js";
const AGENT_LIFECYCLE_KEY = Symbol.for("openclaw.agentLifecycle");
const agentLifecycle = resolveGlobalMap(AGENT_LIFECYCLE_KEY, "close-and-restart");
export class AgentDeletionAuthorityRollbackError extends AggregateError {
}
export class AgentDeletionCommitUncertainError extends Error {
    constructor(cause) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
    }
}
function lifecycleKey(agentId, options) {
    const databasePath = path.resolve(options.path ?? resolveOpenClawStateSqlitePath(options.env ?? process.env));
    return `${databasePath}\0${agentId}`;
}
/** Fence authority producers while an agent deletion is pending or committed. */
export function beginAgentDeletion(entry, options = {}) {
    const id = normalizeAgentId(entry.agentId);
    const key = lifecycleKey(id, options);
    const operationId = crypto.randomUUID();
    const journal = beginAgentDeletionJournal({ ...entry, agentId: id, operationId, deleteFiles: entry.deleteFiles !== false }, options);
    agentLifecycle.set(key, "deleting");
    return {
        entry: journal,
        commit: () => agentLifecycle.set(key, "deleted"),
        fenceDatabasePaths: (paths) => {
            if (!updateAgentDeletionJournalDatabasePaths(id, operationId, paths, options)) {
                throw new Error(`Failed to fence database cleanup paths for agent ${id}.`);
            }
            journal.databasePaths = [...new Set(paths.map((entryPath) => path.resolve(entryPath)))];
        },
        fenceCleanupPaths: (paths) => {
            if (!updateAgentDeletionJournalCleanupPaths(id, operationId, paths, options)) {
                throw new Error(`Failed to fence cleanup paths for agent ${id}.`);
            }
            journal.cleanupPaths = [...paths];
        },
        finish: () => {
            if (completeAgentDeletionJournal(id, operationId, options)) {
                agentLifecycle.set(key, "deleted");
            }
        },
        rollback: () => {
            if (removeAgentDeletionJournal(id, operationId, options)) {
                agentLifecycle.delete(key);
            }
        },
    };
}
/** Atomically claim a completed deletion tombstone for a newly created identity. */
export function claimCompletedAgentDeletion(agentId, operationId, options = {}) {
    const id = normalizeAgentId(agentId);
    const removed = claimCompletedAgentDeletionJournal(id, operationId, options);
    if (removed) {
        agentLifecycle.delete(lifecycleKey(id, options));
    }
    return removed;
}
/** Return whether this process must refuse new authority for an agent id. */
export function isAgentDeletionBlocked(agentId, options = {}) {
    const id = normalizeAgentId(agentId);
    const key = lifecycleKey(id, options);
    const journal = readAgentDeletionJournal(id, options);
    if (!journal) {
        agentLifecycle.delete(key);
    }
    return Boolean(journal);
}
/** Captures the exact durable incarnation of an existing, deletion-safe agent. */
export function captureAgentLifecycleBinding(config, agentId, options = {}) {
    const id = normalizeAgentId(agentId);
    if (!resolveAgentConfig(config, id) || isAgentDeletionBlocked(id, options)) {
        return undefined;
    }
    return Object.freeze({
        agentId: id,
        provenance: readAgentProvenance(id, options) ?? null,
    });
}
/** Revalidates an agent binding against both the roster and lifecycle owner. */
export function matchesAgentLifecycleBinding(config, binding, options = {}) {
    const id = normalizeAgentId(binding.agentId);
    return (id === binding.agentId &&
        Boolean(resolveAgentConfig(config, id)) &&
        !isAgentDeletionBlocked(id, options) &&
        isDeepStrictEqual(readAgentProvenance(id, options) ?? null, binding.provenance));
}
