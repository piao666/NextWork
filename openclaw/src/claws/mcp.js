import { createHash } from "node:crypto";
import { coerceErrorMessage, stableStringify } from "@openclaw/normalization-core";
import { setConfiguredMcpServer } from "../agents/mcp-config-mutation.js";
import { withClawMcpLifecycleLease } from "../agents/mcp-lifecycle-lease.js";
import { canonicalizeConfiguredMcpServer } from "../config/mcp-config-normalize.js";
import { listConfiguredMcpServers } from "../config/mcp-config.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
export const CLAW_MCP_REF_SCHEMA_VERSION = "openclaw.clawMcpServerRef.v1";
export class ClawMcpInstallError extends Error {
    code;
    mcpServers;
    constructor(code, message, mcpServers) {
        super(message);
        this.code = code;
        this.mcpServers = mcpServers;
        this.name = "ClawMcpInstallError";
    }
}
function mcpServerFromActionDetails(details) {
    const { expectedState: _expectedState, prerequisites: _prerequisites, ...server } = details;
    return "command" in server || "url" in server ? server : undefined;
}
function rowToRef(row) {
    return {
        schemaVersion: CLAW_MCP_REF_SCHEMA_VERSION,
        agentId: row.agent_id,
        name: row.name,
        configDigest: row.config_digest,
        relationship: row.relationship,
        origin: row.origin,
        independentOwner: Number(row.independent_owner) === 1,
        status: row.status,
        ...(row.error ? { error: row.error } : {}),
        createdAtMs: Number(row.created_at_ms),
        updatedAtMs: Number(row.updated_at_ms),
    };
}
export function digestClawMcpServer(server) {
    const canonical = canonicalizeConfiguredMcpServer(server);
    return `sha256:${createHash("sha256").update(stableStringify(canonical)).digest("hex")}`;
}
function persistPendingRef(plan, name, server, ownership, options) {
    const nowMs = options.nowMs ?? Date.now();
    const configDigest = digestClawMcpServer(server);
    const database = openOpenClawStateDatabase(options);
    const existing = database.db /* sqlite-allow-raw: read one Claw MCP ownership row. */
        .prepare(`SELECT schema_version, agent_id, name, config_digest, relationship, origin,
              independent_owner, status, error,
              created_at_ms, updated_at_ms
         FROM claw_mcp_server_refs
        WHERE agent_id = ? AND name = ?`)
        .get(plan.agent.finalId, name);
    if (existing) {
        const ref = rowToRef(existing);
        if (ref.configDigest !== configDigest || ref.status === "failed") {
            throw new ClawMcpInstallError("mcp_provenance_conflict", `MCP server ${JSON.stringify(name)} differs from its ownership record.`, [ref]);
        }
        return { ref, existing: true };
    }
    const ref = {
        schemaVersion: CLAW_MCP_REF_SCHEMA_VERSION,
        agentId: plan.agent.finalId,
        name,
        configDigest,
        ...ownership,
        status: "pending",
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
    };
    runOpenClawStateWriteTransaction(({ db }) => {
        db /* sqlite-allow-raw: persist one pending Claw MCP ownership row. */
            .prepare(`INSERT INTO claw_mcp_server_refs (
         agent_id, name, schema_version, config_digest, relationship, origin,
         independent_owner, status, error,
         created_at_ms, updated_at_ms
       ) VALUES (
         @agent_id, @name, @schema_version, @config_digest, @relationship, @origin,
         @independent_owner, @status, NULL,
         @created_at_ms, @updated_at_ms
       )`)
            .run({
            agent_id: ref.agentId,
            name: ref.name,
            schema_version: ref.schemaVersion,
            config_digest: ref.configDigest,
            relationship: ref.relationship,
            origin: ref.origin,
            independent_owner: ref.independentOwner ? 1 : 0,
            status: ref.status,
            created_at_ms: nowMs,
            updated_at_ms: nowMs,
        });
    }, options);
    return { ref, existing: false };
}
function updateRef(ref, update, options) {
    const updated = { ...ref, ...update, updatedAtMs: options.nowMs ?? Date.now() };
    runOpenClawStateWriteTransaction(({ db }) => {
        db /* sqlite-allow-raw: update one Claw MCP ownership row after config write. */
            .prepare(`UPDATE claw_mcp_server_refs
          SET status = @status, error = @error, updated_at_ms = @updated_at_ms
        WHERE agent_id = @agent_id AND name = @name`)
            .run({
            agent_id: ref.agentId,
            name: ref.name,
            status: update.status,
            error: update.error ?? null,
            updated_at_ms: updated.updatedAtMs,
        });
    }, options);
    return updated;
}
export async function installClawMcpServers(plan, options = {}) {
    const setMcpServer = options.setMcpServer ?? setConfiguredMcpServer;
    const listMcpServers = options.listMcpServers ?? listConfiguredMcpServers;
    const refs = [];
    for (const action of plan.actions.filter((candidate) => candidate.kind === "mcpServer")) {
        await withClawMcpLifecycleLease(action.id, options, async () => {
            const server = action.details ? mcpServerFromActionDetails(action.details) : undefined;
            if (!server) {
                throw new ClawMcpInstallError("mcp_plan_invalid", `MCP server action ${JSON.stringify(action.id)} is invalid.`, refs);
            }
            const listed = await listMcpServers();
            if (!listed.ok) {
                throw new ClawMcpInstallError("mcp_preflight_failed", listed.error, refs);
            }
            const configured = listed.mcpServers[action.id];
            const configDigest = digestClawMcpServer(server);
            if (configured && digestClawMcpServer(configured) !== configDigest) {
                throw new ClawMcpInstallError("mcp_config_conflict", `MCP server ${JSON.stringify(action.id)} already exists with different configuration.`, refs);
            }
            const existingRefs = readClawMcpServerRefsByName(action.id, options);
            const inheritsClawOrigin = existingRefs.length > 0 &&
                existingRefs.every((candidate) => candidate.origin === "claw-introduced" && !candidate.independentOwner);
            const ownership = configured
                ? {
                    relationship: "referenced",
                    origin: inheritsClawOrigin ? "claw-introduced" : "pre-existing",
                    independentOwner: !inheritsClawOrigin,
                }
                : {
                    relationship: "managed",
                    origin: "claw-introduced",
                    independentOwner: false,
                };
            const pendingResult = persistPendingRef(plan, action.id, server, ownership, options);
            let pending = pendingResult.ref;
            refs.push(pending);
            if (pending.status === "complete") {
                if (configured) {
                    return;
                }
                const hasSiblingOwner = readClawMcpServerRefsByName(action.id, options).some((candidate) => candidate.agentId !== plan.agent.finalId);
                if (pending.relationship !== "managed" ||
                    pending.origin !== "claw-introduced" ||
                    pending.independentOwner ||
                    hasSiblingOwner) {
                    throw new ClawMcpInstallError("mcp_reconcile_conflict", `MCP server ${JSON.stringify(action.id)} was removed while shared or independently owned and will not be recreated.`, refs);
                }
                pending = updateRef(pending, { status: "pending" }, options);
                refs[refs.length - 1] = pending;
            }
            if (pendingResult.existing && configured) {
                if (digestClawMcpServer(configured) !== pending.configDigest) {
                    throw new ClawMcpInstallError("mcp_reconcile_conflict", `MCP server ${JSON.stringify(action.id)} changed after an ambiguous write.`, refs);
                }
                refs[refs.length - 1] = updateRef(pending, { status: "complete" }, options);
                return;
            }
            if (configured) {
                refs[refs.length - 1] = updateRef(pending, { status: "complete" }, options);
                return;
            }
            let result;
            try {
                result = await setMcpServer({
                    name: action.id,
                    server,
                    createOnly: true,
                    recordIndependentOwner: false,
                });
            }
            catch (error) {
                const message = coerceErrorMessage(error);
                throw new ClawMcpInstallError("mcp_install_uncertain", message, refs);
            }
            if (!result.ok) {
                refs[refs.length - 1] = updateRef(pending, { status: "failed", error: result.error }, options);
                throw new ClawMcpInstallError("mcp_install_failed", result.error, refs);
            }
            try {
                refs[refs.length - 1] = updateRef(pending, { status: "complete" }, options);
            }
            catch (error) {
                const message = coerceErrorMessage(error);
                throw new ClawMcpInstallError("mcp_provenance_failed", `MCP server was configured, but ownership could not be persisted: ${message}`, refs);
            }
        });
    }
    return refs;
}
export function readClawMcpServerRefs(agentId, options = {}) {
    const database = openOpenClawStateDatabase(options);
    if (options.readOnly &&
        !database.db /* sqlite-allow-raw: read-only Claw MCP table-existence probe. */
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'claw_mcp_server_refs'")
            .get()) {
        return [];
    }
    const rows = database.db /* sqlite-allow-raw: read Claw MCP refs for one agent. */
        .prepare(`SELECT schema_version, agent_id, name, config_digest, relationship, origin,
              independent_owner, status, error,
              created_at_ms, updated_at_ms
         FROM claw_mcp_server_refs
        WHERE agent_id = ?
        ORDER BY name`)
        .all(agentId);
    return rows.map(rowToRef);
}
export function readClawMcpServerRefsByName(name, options = {}) {
    const database = openOpenClawStateDatabase(options);
    if (options.readOnly &&
        !database.db /* sqlite-allow-raw: read-only Claw MCP table-existence probe. */
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'claw_mcp_server_refs'")
            .get()) {
        return [];
    }
    const rows = database.db /* sqlite-allow-raw: read sibling Claw MCP refs by server name. */
        .prepare(`SELECT schema_version, agent_id, name, config_digest, relationship, origin,
              independent_owner, status, error,
              created_at_ms, updated_at_ms
         FROM claw_mcp_server_refs
        WHERE name = ?
        ORDER BY agent_id`)
        .all(name);
    return rows.map(rowToRef);
}
export function clawMcpRemovalSelector(ref) {
    return `mcp:${ref.name}`;
}
export function planClawMcpServerRemoval(ref, options = {}) {
    const otherRefs = readClawMcpServerRefsByName(ref.name, options).filter((candidate) => candidate.agentId !== ref.agentId);
    const affectedClawAgentIds = otherRefs.map((candidate) => candidate.agentId).toSorted();
    const cleanup = options.referencedCleanup ?? { mode: "retain" };
    const explicitlySelected = cleanup.mode === "remove-selected" &&
        (cleanup.selected ?? []).includes(clawMcpRemovalSelector(ref));
    const conflicts = affectedClawAgentIds.length > 0 || ref.independentOwner || ref.origin === "pre-existing";
    const release = (reason, blocked = false) => ({
        ref,
        action: "release",
        blocked,
        affectedClawAgentIds,
        reason,
    });
    if (ref.relationship === "managed") {
        if (explicitlySelected) {
            return release("--remove-referenced only accepts resources with a referenced relationship.", true);
        }
        if (affectedClawAgentIds.length > 0) {
            return release("Another Claw still references this MCP server.");
        }
        if (ref.independentOwner) {
            return release("MCP server has a current non-Claw owner.");
        }
        return { ref, action: "remove", blocked: false, affectedClawAgentIds };
    }
    if (!explicitlySelected && cleanup.mode !== "remove-if-unused") {
        return release("Referenced resources are retained unless a cleanup mode selects them.");
    }
    if (!explicitlySelected && conflicts) {
        return release(affectedClawAgentIds.length > 0
            ? "Another Claw still references this MCP server."
            : "MCP server has a current non-Claw owner or pre-existing origin.");
    }
    if (explicitlySelected && conflicts && !cleanup.allowConflicts) {
        return release("Selected MCP server has other Claw dependents, a non-Claw owner, or pre-existing origin; explicit conflict override is required.", true);
    }
    return { ref, action: "remove", blocked: false, affectedClawAgentIds };
}
export function reconcileClawMcpServerRefs(agentId, configuredServers, options = {}) {
    return readClawMcpServerRefs(agentId, options).map((ref) => {
        if (ref.status !== "pending") {
            return ref;
        }
        const configured = configuredServers[ref.name];
        return configured && digestClawMcpServer(configured) === ref.configDigest
            ? updateRef(ref, { status: "complete" }, options)
            : ref;
    });
}
export function deleteClawMcpServerRef(agentId, name, options = {}) {
    runOpenClawStateWriteTransaction(({ db }) => {
        db /* sqlite-allow-raw: delete one released Claw MCP ownership row. */
            .prepare("DELETE FROM claw_mcp_server_refs WHERE agent_id = ? AND name = ?")
            .run(agentId, name);
    }, options);
}
export function upsertClawMcpServerRef(ref, options = {}) {
    runOpenClawStateWriteTransaction(({ db }) => {
        db /* sqlite-allow-raw: Claw MCP lifecycle provenance write. */
            .prepare(`INSERT INTO claw_mcp_server_refs (
         agent_id, name, schema_version, config_digest, relationship, origin,
         independent_owner, status, error,
         created_at_ms, updated_at_ms
       ) VALUES (
         @agent_id, @name, @schema_version, @config_digest, @relationship, @origin,
         @independent_owner, @status, @error,
         @created_at_ms, @updated_at_ms
       )
       ON CONFLICT(agent_id, name) DO UPDATE SET
         schema_version = excluded.schema_version,
         config_digest = excluded.config_digest,
         relationship = excluded.relationship,
         origin = excluded.origin,
         independent_owner = excluded.independent_owner,
         status = excluded.status,
         error = excluded.error,
         updated_at_ms = excluded.updated_at_ms`)
            .run({
            agent_id: ref.agentId,
            name: ref.name,
            schema_version: ref.schemaVersion,
            config_digest: ref.configDigest,
            relationship: ref.relationship,
            origin: ref.origin,
            independent_owner: ref.independentOwner ? 1 : 0,
            status: ref.status,
            error: ref.error ?? null,
            created_at_ms: ref.createdAtMs,
            updated_at_ms: ref.updatedAtMs,
        });
    }, options);
}
