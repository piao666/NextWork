import { executeSqliteQuerySync } from "../../infra/kysely-sync.js";
import { withOpenClawAgentDatabaseReadOnly } from "../../state/openclaw-agent-db-readonly.js";
import { SESSION_PARTICIPANTS_TABLE } from "../../state/openclaw-agent-session-participants-schema.js";
import { tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
import { getSessionKysely, resolveSqliteReadScope, toDatabaseOptions, } from "./session-accessor.sqlite-scope.js";
import { readParticipantIdentity, } from "./session-participant-identity.js";
function participantRecordsBySessionKey(database, sessionKeys) {
    const records = new Map();
    if (!tableExists(database, SESSION_PARTICIPANTS_TABLE) || sessionKeys?.length === 0) {
        return records;
    }
    let query = getSessionKysely(database).selectFrom("session_participants").selectAll();
    if (sessionKeys) {
        query = query.where("session_key", "in", sessionKeys);
    }
    for (const row of executeSqliteQuerySync(database, query
        .orderBy("session_key")
        .orderBy("first_prompted_at")
        .orderBy("actor_id")
        .orderBy("identity_namespace")).rows) {
        const participants = records.get(row.session_key) ?? [];
        participants.push({
            identity: readParticipantIdentity(row.identity_namespace, row.actor_id),
            contributionCount: row.contribution_count,
            firstPromptedAt: row.first_prompted_at,
            lastPromptedAt: row.last_prompted_at,
        });
        records.set(row.session_key, participants);
    }
    return records;
}
function withProjectedParticipants(entry, records) {
    if (records.length === 0) {
        return entry;
    }
    return {
        ...entry,
        participants: records.map(({ identity }) => ({ identity })),
        participantCount: records.length,
    };
}
export function projectSqliteSessionParticipants(database, sessionKey, entry) {
    return withProjectedParticipants(entry, participantRecordsBySessionKey(database, [sessionKey]).get(sessionKey) ?? []);
}
export function projectSqliteSessionParticipantsBatch(database, entries) {
    const records = participantRecordsBySessionKey(database, [...entries.keys()]);
    return new Map([...entries].map(([sessionKey, entry]) => [
        sessionKey,
        withProjectedParticipants(entry, records.get(sessionKey) ?? []),
    ]));
}
export function listSessionParticipantsReadOnly(scope) {
    const resolved = resolveSqliteReadScope(scope);
    const result = withOpenClawAgentDatabaseReadOnly((database) => participantRecordsBySessionKey(database.db, scope.sessionKey ? [scope.sessionKey] : undefined), toDatabaseOptions(resolved));
    return result.found ? result.value : new Map();
}
