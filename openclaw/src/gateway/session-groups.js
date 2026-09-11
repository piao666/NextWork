import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveAllAgentSessionStoreTargetsSync } from "../config/sessions.js";
import { applySessionEntryReplacements, listSessionEntriesReadOnly, } from "../config/sessions/session-accessor.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import { readConfigMachineState } from "../state/config-machine-state.js";
import { ensureColumn, tableHasColumn } from "../state/openclaw-state-db-schema-helpers.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { SessionMutationAuthorizationChangedError, } from "./session-mutation-authorization-error.js";
export class SessionGroupNotFoundError extends Error {
    constructor(name) {
        super(`unknown session group: ${name}`);
        this.name = "SessionGroupNotFoundError";
    }
}
export class SessionGroupNotEmptyError extends Error {
    groups;
    constructor(groups) {
        super(`sessions.groups.put cannot drop groups that still have member sessions: ${groups
            .map((group) => `"${group.name}" (${group.memberSessions})`)
            .join(", ")}; include them in names or remove them via sessions.groups.delete`);
        this.groups = groups;
        this.name = "SessionGroupNotEmptyError";
    }
}
const ensuredSessionGroupDefaultsDatabases = new WeakSet();
const SIDEBAR_SECTION_ORDER_STATE_KEY = "sidebar.sectionOrder";
function dbFor(env) {
    return openOpenClawStateDatabase({ env }).db;
}
function kyselyFor(db) {
    return getNodeSqliteKysely(db);
}
// Config-machine-state helpers open their own transaction; use direct Kysely
// so sidebar edits stay inside the existing session-group write transaction.
function updateSidebarSectionOrder(db, update) {
    const kysely = kyselyFor(db);
    const row = executeSqliteQuerySync(db, kysely
        .selectFrom("config_machine_state")
        .select("value_json")
        .where("state_key", "=", SIDEBAR_SECTION_ORDER_STATE_KEY)).rows[0];
    // SAFETY: The sidebar owner and v12 migration store this key only as a string array.
    const next = update(row ? JSON.parse(row.value_json) : undefined);
    if (!next) {
        return;
    }
    const valueJson = JSON.stringify(next);
    const updatedAtMs = Date.now();
    executeSqliteQuerySync(db, kysely
        .insertInto("config_machine_state")
        .values({
        state_key: SIDEBAR_SECTION_ORDER_STATE_KEY,
        value_json: valueJson,
        updated_at_ms: updatedAtMs,
    })
        .onConflict((conflict) => conflict.column("state_key").doUpdateSet({
        value_json: valueJson,
        updated_at_ms: updatedAtMs,
    })));
}
function hasSessionGroupDefaultsSchema(db) {
    return (tableHasColumn(db, "session_groups", "cwd") && tableHasColumn(db, "session_groups", "worktree"));
}
export function normalizeGroupNames(names) {
    const seen = new Set();
    const normalized = [];
    for (const raw of names) {
        const name = normalizeOptionalString(raw);
        if (!name || seen.has(name)) {
            continue;
        }
        seen.add(name);
        normalized.push(name);
    }
    return normalized;
}
function normalizeSidebarSectionOrder(sectionOrder, groupNames) {
    const groups = new Set(groupNames);
    const seen = new Set();
    const normalized = [];
    for (const raw of sectionOrder) {
        const sectionId = raw.trim();
        let canonical = null;
        if (sectionId === "ungrouped" || sectionId === "groups" || sectionId === "work") {
            canonical = sectionId;
        }
        else if (sectionId.startsWith("category:")) {
            const name = normalizeOptionalString(sectionId.slice("category:".length));
            if (name && groups.has(name)) {
                canonical = `category:${name}`;
            }
        }
        else if (sectionId.startsWith("catalog:")) {
            const catalogId = normalizeOptionalString(sectionId.slice("catalog:".length));
            if (catalogId) {
                canonical = `catalog:${catalogId}`;
            }
        }
        if (!canonical || seen.has(canonical)) {
            continue;
        }
        seen.add(canonical);
        normalized.push(canonical);
    }
    return normalized;
}
export function listSessionGroups(env = process.env) {
    const db = dbFor(env);
    const query = kyselyFor(db)
        .selectFrom("session_groups")
        .select(["name", "position"])
        .orderBy("position", "asc")
        .orderBy("name", "asc");
    return executeSqliteQuerySync(db, query).rows;
}
export function listSessionGroupDefaults(env = process.env) {
    const db = dbFor(env);
    if (!hasSessionGroupDefaultsSchema(db)) {
        return listSessionGroups(env).map(({ name }) => ({ name }));
    }
    return executeSqliteQuerySync(db, kyselyFor(db)
        .selectFrom("session_groups")
        .select(["name", "cwd", "worktree"])
        .orderBy("position", "asc")
        .orderBy("name", "asc")).rows.map((row) => {
        const group = { name: row.name };
        if (row.cwd) {
            group.cwd = row.cwd;
        }
        if (row.worktree !== null) {
            group.worktree = row.worktree === 1;
        }
        return group;
    });
}
export function listSidebarSectionOrder(env = process.env) {
    return readConfigMachineState(SIDEBAR_SECTION_ORDER_STATE_KEY, { env }) ?? [];
}
/**
 * Replaces the ordered catalog. Dropping a name whose group still has member
 * sessions is rejected: member sweeps stay owned by sessions.groups.delete,
 * so a put can never leave dangling categories that resurrect the group.
 */
export function putSessionGroups(params) {
    const { cfg, names, sectionOrder, env = process.env } = params;
    const normalized = normalizeGroupNames(names);
    const normalizedSectionOrder = sectionOrder === undefined ? undefined : normalizeSidebarSectionOrder(sectionOrder, normalized);
    params.assertCurrent?.();
    const dropped = listSessionGroups(env).filter((group) => !normalized.includes(group.name));
    if (dropped.length > 0) {
        // Accepted race: sessions.patch can assign a dropped category between this scan and commit.
        // That residue self-heals via ensureSessionGroupRegistered absorption on the next patch.
        const targetsByName = resolveSessionGroupMutationTargetsByName(cfg, env);
        // Unlike updateMemberCategories, put has not committed any catalog changes yet.
        // Fail closed on changed targets before disclosing any member counts.
        for (const { name } of dropped) {
            for (const target of targetsByName.get(name) ?? []) {
                params.assertTargetCurrent?.({ agentId: target.agentId, sessionKey: target.sessionKey });
            }
        }
        const nonEmpty = dropped
            .map(({ name }) => ({ name, memberSessions: targetsByName.get(name)?.length ?? 0 }))
            .filter((group) => group.memberSessions > 0);
        if (nonEmpty.length > 0) {
            throw new SessionGroupNotEmptyError(nonEmpty);
        }
    }
    const now = Date.now();
    runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = kyselyFor(db);
        const existing = new Map(executeSqliteQuerySync(db, kysely.selectFrom("session_groups").select(["name", "created_at"])).rows.map((row) => [row.name, row]));
        executeSqliteQuerySync(db, normalized.length === 0
            ? kysely.deleteFrom("session_groups")
            : kysely.deleteFrom("session_groups").where("name", "not in", normalized));
        normalized.forEach((name, position) => {
            const prior = existing.get(name);
            executeSqliteQuerySync(db, prior
                ? kysely.updateTable("session_groups").set({ position }).where("name", "=", name)
                : kysely.insertInto("session_groups").values({
                    name,
                    position,
                    created_at: now,
                }));
        });
        if (normalizedSectionOrder) {
            updateSidebarSectionOrder(db, () => normalizedSectionOrder);
            // `names` remains authoritative for group-only surfaces such as the Sessions page.
            // The sidebar stores the caller's cross-section order without silently deriving it.
        }
    }, { env });
    return listSessionGroups(env);
}
/**
 * Absorbs a category assigned through sessions.patch so the catalog keeps
 * covering every group an operator UI can observe, appended at the end.
 */
export function ensureSessionGroupRegistered(name, env = process.env) {
    const normalized = normalizeOptionalString(name);
    if (!normalized) {
        return false;
    }
    let inserted = false;
    runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = kyselyFor(db);
        const existing = executeSqliteQuerySync(db, kysely.selectFrom("session_groups").select("name").where("name", "=", normalized).limit(1)).rows[0];
        if (existing) {
            return;
        }
        inserted = true;
        const maxRow = executeSqliteQuerySync(db, kysely.selectFrom("session_groups").select("position").orderBy("position", "desc").limit(1)).rows[0];
        executeSqliteQuerySync(db, kysely.insertInto("session_groups").values({
            name: normalized,
            position: (maxRow?.position ?? -1) + 1,
            created_at: Date.now(),
        }));
    }, { env });
    return inserted;
}
function renameCatalogEntry(from, to, env) {
    runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = kyselyFor(db);
        const hasDefaults = hasSessionGroupDefaultsSchema(db);
        const source = executeSqliteQuerySync(db, hasDefaults
            ? kysely.selectFrom("session_groups").selectAll().where("name", "=", from).limit(1)
            : kysely
                .selectFrom("session_groups")
                .select(["name", "position", "created_at"])
                .where("name", "=", from)
                .limit(1)).rows[0];
        if (!source) {
            throw new SessionGroupNotFoundError(from);
        }
        const targetExists = executeSqliteQuerySync(db, kysely.selectFrom("session_groups").select("name").where("name", "=", to).limit(1)).rows[0];
        const sourceSectionId = `category:${from}`;
        const targetSectionId = `category:${to}`;
        executeSqliteQuerySync(db, kysely.deleteFrom("session_groups").where("name", "=", from));
        updateSidebarSectionOrder(db, (current) => {
            if (!current?.includes(sourceSectionId)) {
                return undefined;
            }
            // A target slot already owns the merged group's position; retire the source slot.
            return current.includes(targetSectionId)
                ? current.filter((sectionId) => sectionId !== sourceSectionId)
                : current.map((sectionId) => sectionId === sourceSectionId ? targetSectionId : sectionId);
        });
        if (targetExists) {
            // Rename into an existing group merges memberships; keep its catalog row.
            return;
        }
        const base = {
            name: to,
            position: source.position,
            created_at: source.created_at,
        };
        executeSqliteQuerySync(db, kysely.insertInto("session_groups").values(hasDefaults
            ? {
                ...base,
                cwd: "cwd" in source && typeof source.cwd === "string" ? source.cwd : null,
                worktree: "worktree" in source && typeof source.worktree === "number"
                    ? source.worktree
                    : null,
            }
            : base));
    }, { env });
}
export function updateSessionGroupDefaults(name, defaults, env = process.env) {
    const normalized = normalizeOptionalString(name);
    if (!normalized) {
        throw new Error("group defaults update requires a non-empty name");
    }
    const database = openOpenClawStateDatabase({ env });
    let updated = false;
    let defaultsSchemaEnsured = false;
    runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = kyselyFor(db);
        const existing = executeSqliteQuerySync(db, kysely.selectFrom("session_groups").select("name").where("name", "=", normalized).limit(1)).rows[0];
        if (!existing) {
            return;
        }
        if (!ensuredSessionGroupDefaultsDatabases.has(db)) {
            ensureColumn(db, "session_groups", "cwd TEXT");
            ensureColumn(db, "session_groups", "worktree INTEGER");
            defaultsSchemaEnsured = true;
        }
        const result = executeSqliteQuerySync(db, kysely
            .updateTable("session_groups")
            .set({
            cwd: normalizeOptionalString(defaults.cwd) ?? null,
            worktree: defaults.worktree ? 1 : 0,
        })
            .where("name", "=", normalized));
        updated = result.numAffectedRows === 1n;
    }, { env });
    if (defaultsSchemaEnsured) {
        ensuredSessionGroupDefaultsDatabases.add(database.db);
    }
    return updated ? listSessionGroupDefaults(env) : null;
}
export function resolveSessionGroupMutationTargetsByName(cfg, env = process.env) {
    const targetsByName = new Map();
    for (const storeTarget of resolveAllAgentSessionStoreTargetsSync(cfg, { env })) {
        for (const { sessionKey, entry } of listSessionEntriesReadOnly({
            agentId: storeTarget.agentId,
            storePath: storeTarget.storePath,
        })) {
            const groupName = normalizeOptionalString(entry.category);
            if (!groupName) {
                continue;
            }
            const targets = targetsByName.get(groupName) ?? [];
            targets.push({ sessionKey, agentId: storeTarget.agentId });
            targetsByName.set(groupName, targets);
        }
    }
    return targetsByName;
}
/**
 * Bulk-updates member session categories across every agent store without
 * bumping updatedAt: group maintenance must not reshuffle recency ordering.
 */
async function updateMemberCategories(cfg, from, to, env, assertTargetCurrent) {
    let updated = 0;
    for (const target of resolveAllAgentSessionStoreTargetsSync(cfg, { env })) {
        updated += await applySessionEntryReplacements({
            storePath: target.storePath,
            update: (entries) => {
                const replacements = entries.flatMap(({ sessionKey, entry }) => {
                    if (entry.category?.trim() !== from) {
                        return [];
                    }
                    try {
                        assertTargetCurrent?.({ agentId: target.agentId, sessionKey });
                    }
                    catch (error) {
                        if (error instanceof SessionMutationAuthorizationChangedError) {
                            // Group membership spans separate agent databases. Once the catalog commit starts,
                            // skip a concurrently replaced target instead of failing after earlier stores wrote.
                            return [];
                        }
                        throw error;
                    }
                    const next = { ...entry };
                    if (to === undefined) {
                        delete next.category;
                    }
                    else {
                        next.category = to;
                    }
                    return [{ sessionKey, entry: next }];
                });
                return { replacements, result: replacements.length };
            },
        });
    }
    return updated;
}
export async function renameSessionGroup(params) {
    const env = params.env ?? process.env;
    const from = normalizeOptionalString(params.name);
    const to = normalizeOptionalString(params.to);
    if (!from || !to) {
        throw new Error("group rename requires non-empty names");
    }
    if (from !== to) {
        params.assertCurrent?.();
        renameCatalogEntry(from, to, env);
    }
    const updatedSessions = from === to
        ? 0
        : await updateMemberCategories(params.cfg, from, to, env, params.assertTargetCurrent);
    return {
        groups: listSessionGroups(env),
        sectionOrder: listSidebarSectionOrder(env),
        updatedSessions,
    };
}
export async function deleteSessionGroup(params) {
    const env = params.env ?? process.env;
    const name = normalizeOptionalString(params.name);
    if (!name) {
        throw new Error("group delete requires a non-empty name");
    }
    params.assertCurrent?.();
    runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = kyselyFor(db);
        executeSqliteQuerySync(db, kysely.deleteFrom("session_groups").where("name", "=", name));
        const sectionId = `category:${name}`;
        updateSidebarSectionOrder(db, (current) => current?.includes(sectionId)
            ? current.filter((section) => section !== sectionId)
            : undefined);
    }, { env });
    const updatedSessions = await updateMemberCategories(params.cfg, name, undefined, env, params.assertTargetCurrent);
    return {
        groups: listSessionGroups(env),
        sectionOrder: listSidebarSectionOrder(env),
        updatedSessions,
    };
}
