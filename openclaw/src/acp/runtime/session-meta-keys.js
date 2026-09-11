import { tryResolveLegacyCompatibilityAgentId } from "../../config/legacy.default-agent-owner.js";
import { resolvePersistedSessionStoreOwnerForKey } from "../../config/sessions/session-store-owner.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { normalizeAgentId, parseAgentSessionKey } from "../../routing/session-key.js";
import { runOpenClawStateWriteTransaction } from "../../state/openclaw-state-db.js";
export function getAcpSessionKysely(db) {
    return getNodeSqliteKysely(db);
}
export function selectAcpSessionRow(db, sessionKey) {
    return executeSqliteQueryTakeFirstSync(db, getAcpSessionKysely(db)
        .selectFrom("acp_sessions")
        .selectAll()
        .where("session_key", "=", sessionKey));
}
const ACP_DATABASE_KEY_PREFIX = "@acp:v1:";
const ACP_LEGACY_AGENT_SCOPED_DB_KEY_PREFIX = "@agent:";
export function buildAcpDatabaseSessionKey(storeSessionKey, agentId) {
    const normalizedKey = storeSessionKey.trim();
    const identity = [agentId ? normalizeAgentId(agentId) : null, normalizedKey];
    return `${ACP_DATABASE_KEY_PREFIX}${Buffer.from(JSON.stringify(identity), "utf8").toString("base64url")}`;
}
function parseAcpDatabaseSessionKey(sessionKey) {
    if (sessionKey.startsWith(ACP_DATABASE_KEY_PREFIX)) {
        try {
            const decoded = JSON.parse(Buffer.from(sessionKey.slice(ACP_DATABASE_KEY_PREFIX.length), "base64url").toString("utf8"));
            if (Array.isArray(decoded) &&
                decoded.length === 2 &&
                (decoded[0] === null || typeof decoded[0] === "string") &&
                typeof decoded[1] === "string") {
                return {
                    ...(decoded[0] ? { agentId: normalizeAgentId(decoded[0]) } : {}),
                    storeSessionKey: decoded[1],
                };
            }
        }
        catch {
            // A legacy raw key may happen to use the reserved prefix. Treat it as raw.
        }
        return { storeSessionKey: sessionKey };
    }
    if (!sessionKey.startsWith(ACP_LEGACY_AGENT_SCOPED_DB_KEY_PREFIX)) {
        return { storeSessionKey: sessionKey };
    }
    const remainder = sessionKey.slice(ACP_LEGACY_AGENT_SCOPED_DB_KEY_PREFIX.length);
    const separator = remainder.indexOf(":");
    return separator > 0
        ? {
            agentId: normalizeAgentId(remainder.slice(0, separator)),
            storeSessionKey: remainder.slice(separator + 1),
        }
        : { storeSessionKey: sessionKey };
}
export function parseAcpDatabaseSessionKeyCandidates(sessionKey) {
    const parsed = parseAcpDatabaseSessionKey(sessionKey);
    if (parsed.storeSessionKey === sessionKey && parsed.agentId === undefined) {
        return [parsed];
    }
    return [parsed, { storeSessionKey: sessionKey }];
}
function resolveAcpLegacyUnscopedOwner(cfg, storeSessionKey) {
    if (!cfg) {
        return undefined;
    }
    const persistedOwner = resolvePersistedSessionStoreOwnerForKey(cfg, storeSessionKey);
    return persistedOwner.kind === "configured"
        ? persistedOwner.agentId
        : persistedOwner.kind === "none"
            ? tryResolveLegacyCompatibilityAgentId(cfg)
            : undefined;
}
export function legacyAcpDatabaseSessionKeys(storeSessionKey, agentId, cfg) {
    const normalizedKey = storeSessionKey.trim();
    const keys = [];
    if (agentId && !parseAgentSessionKey(normalizedKey)) {
        keys.push(`${ACP_LEGACY_AGENT_SCOPED_DB_KEY_PREFIX}${normalizeAgentId(agentId)}:${normalizedKey}`);
    }
    const compatibilityOwner = resolveAcpLegacyUnscopedOwner(cfg, normalizedKey);
    if (parseAgentSessionKey(normalizedKey) ||
        !agentId ||
        compatibilityOwner === normalizeAgentId(agentId)) {
        keys.push(normalizedKey);
    }
    return [...new Set(keys)];
}
export function acpSessionRowMatchesEntry(row, entry) {
    return (row.session_id == null ||
        row.session_id === entry?.lifecycleRevision ||
        (row.session_id === entry?.sessionId &&
            (entry?.sessionStartedAt === undefined || row.updated_at >= entry.sessionStartedAt)));
}
export function selectAcpSessionRowForStoreEntry(db, storeSessionKey, agentId, cfg, entry) {
    const databaseKey = buildAcpDatabaseSessionKey(storeSessionKey, agentId);
    for (const key of [databaseKey, ...legacyAcpDatabaseSessionKeys(storeSessionKey, agentId, cfg)]) {
        const row = selectAcpSessionRow(db, key);
        if (row && (!entry || acpSessionRowMatchesEntry(row, entry))) {
            return row;
        }
    }
    return undefined;
}
export function resolveReadableAcpSessionRow(params) {
    const { row, entry } = params;
    if (!row || !acpSessionRowMatchesEntry(row, entry)) {
        return undefined;
    }
    const legacySessionId = entry?.sessionId;
    const lifecycleRevision = entry?.lifecycleRevision;
    if (!legacySessionId ||
        !lifecycleRevision ||
        row.session_id !== legacySessionId ||
        row.session_id === lifecycleRevision) {
        return row;
    }
    return runOpenClawStateWriteTransaction((database) => {
        const current = selectAcpSessionRow(database.db, row.session_key);
        if (!current || current.session_id === lifecycleRevision || current.session_id == null) {
            return current;
        }
        if (current.session_id !== legacySessionId) {
            return undefined;
        }
        executeSqliteQuerySync(database.db, getAcpSessionKysely(database.db)
            .updateTable("acp_sessions")
            .set({ session_id: lifecycleRevision })
            .where("session_key", "=", row.session_key)
            .where("session_id", "=", legacySessionId));
        return { ...current, session_id: lifecycleRevision };
    }, { env: params.env, path: params.databasePath });
}
