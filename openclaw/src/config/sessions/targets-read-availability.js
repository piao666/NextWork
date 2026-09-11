import fs from "node:fs";
import path from "node:path";
import { normalizeAgentId, parseAgentSessionKey } from "../../routing/session-key.js";
import { withOpenClawAgentDatabaseReadOnly } from "../../state/openclaw-agent-db-readonly.js";
import { resolveSessionStorePathCore } from "./paths.js";
import { readSessionEntryKeys } from "./session-accessor.sqlite-entry-store.js";
import { resolveSqliteTargetFromSessionStorePath } from "./session-sqlite-target.js";
import { resolvePersistedSessionStoreOwner } from "./session-store-owner.js";
import { dedupeSessionStoreTargetsBySqliteTarget, } from "./targets-collision.js";
import { isPerAgentSessionStoreConfig, listConfiguredSessionStoreAgentIds, resolveExistingAgentSessionStoreTargetsSync, } from "./targets.js";
function resolveReadDefaultAgentId(cfg, targetAgentId) {
    const persistedOwner = resolvePersistedSessionStoreOwner(cfg);
    return persistedOwner.kind === "none" ? normalizeAgentId(targetAgentId) : persistedOwner.agentId;
}
function dedupeTargetsByStorePath(targets) {
    return [...new Map(targets.map((target) => [target.storePath, target])).values()];
}
function readSessionStoreTargetSnapshot(params) {
    const cacheKey = path.resolve(params.sqlitePath);
    const cached = params.cache?.get(cacheKey);
    if (cached) {
        return cached;
    }
    let snapshot;
    if (!fs.existsSync(params.sqlitePath)) {
        snapshot = { available: false, reason: "database-missing" };
    }
    else {
        const result = withOpenClawAgentDatabaseReadOnly((database) => {
            const scopedAgentIds = new Set();
            let hasUnscopedRow = false;
            for (const sessionKey of readSessionEntryKeys(database)) {
                const parsed = parseAgentSessionKey(sessionKey);
                if (parsed) {
                    scopedAgentIds.add(normalizeAgentId(parsed.agentId));
                }
                else {
                    hasUnscopedRow = true;
                }
            }
            return { databaseAgentId: params.databaseAgentId, hasUnscopedRow, scopedAgentIds };
        }, { agentId: params.databaseAgentId, env: params.env, path: params.sqlitePath });
        snapshot = result.found
            ? { available: true, ...result.value }
            : { available: false, reason: result.reason };
    }
    params.cache?.set(cacheKey, snapshot);
    return snapshot;
}
function resolveFixedSessionStoreTargetsReadOnly(cfg, requested, env, cache) {
    const storeConfig = cfg.session?.store;
    const defaultAgentId = resolveReadDefaultAgentId(cfg, requested);
    const fixedTarget = {
        agentId: requested,
        storePath: resolveSessionStorePathCore(storeConfig, { agentId: requested, env }),
    };
    try {
        const configuredTargets = listConfiguredSessionStoreAgentIds(cfg).map((configuredAgentId) => ({
            agentId: configuredAgentId,
            storePath: resolveSessionStorePathCore(storeConfig, { agentId: configuredAgentId, env }),
        }));
        if (!configuredTargets.some((target) => normalizeAgentId(target.agentId) === requested)) {
            configuredTargets.push(fixedTarget);
        }
        const resolvedTarget = resolveSqliteTargetFromSessionStorePath(fixedTarget.storePath, {
            agentId: requested,
            defaultAgentId,
            env,
        });
        const snapshot = readSessionStoreTargetSnapshot({
            cache,
            databaseAgentId: normalizeAgentId(resolvedTarget.agentId ?? defaultAgentId),
            env,
            sqlitePath: resolvedTarget.path,
        });
        if (!snapshot.available) {
            return snapshot;
        }
        if (snapshot.scopedAgentIds.has(requested)) {
            return { available: true, targets: [fixedTarget] };
        }
        const ownerValidated = resolvedTarget.shared === true ||
            dedupeSessionStoreTargetsBySqliteTarget(configuredTargets, {
                defaultAgentId,
                env,
            }).some((target) => normalizeAgentId(target.agentId) === requested);
        if (!ownerValidated) {
            return { available: false, reason: "read-failed" };
        }
        const ownsUnscopedRows = snapshot.databaseAgentId === requested && snapshot.hasUnscopedRow;
        return { available: true, targets: ownsUnscopedRows ? [fixedTarget] : [] };
    }
    catch {
        return { available: false, reason: "read-failed" };
    }
}
/** Resolves every plausible store while preserving read availability and ownership. */
export function resolveExistingAgentSessionStoreTargetsReadOnlyResult(cfg, agentId, params = {}) {
    const env = params.env ?? process.env;
    const requested = normalizeAgentId(agentId);
    if (!isPerAgentSessionStoreConfig(cfg.session?.store)) {
        return resolveFixedSessionStoreTargetsReadOnly(cfg, requested, env, params.cache);
    }
    const configuredTarget = {
        agentId: requested,
        storePath: resolveSessionStorePathCore(cfg.session?.store, { agentId: requested, env }),
    };
    const candidates = dedupeTargetsByStorePath([
        configuredTarget,
        ...resolveExistingAgentSessionStoreTargetsSync(cfg, requested, { env }),
    ]);
    const targets = [];
    for (const target of candidates) {
        const defaultAgentId = resolveReadDefaultAgentId(cfg, target.agentId);
        const resolved = resolveSqliteTargetFromSessionStorePath(target.storePath, {
            agentId: target.agentId,
            defaultAgentId,
            env,
        });
        const snapshot = readSessionStoreTargetSnapshot({
            cache: params.cache,
            databaseAgentId: normalizeAgentId(resolved.agentId ?? target.agentId),
            env,
            sqlitePath: resolved.path,
        });
        if (!snapshot.available) {
            // The configured template may point at a store that has not been
            // created yet (fresh config, store migration window) while the agent's
            // real sessions live in a discovered store. A missing candidate must
            // not poison the readable siblings — treating it as whole-agent
            // unavailability made session-evidence consumers report "absent" and
            // destroy live worker placements. Broken-but-present stores still fail
            // the whole agent: partial visibility must never prove absence.
            if (snapshot.reason === "database-missing") {
                continue;
            }
            return snapshot;
        }
        targets.push(target);
    }
    if (targets.length === 0) {
        return { available: false, reason: "database-missing" };
    }
    return { available: true, targets };
}
