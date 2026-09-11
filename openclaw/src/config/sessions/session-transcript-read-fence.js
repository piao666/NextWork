import { AsyncLocalStorage } from "node:async_hooks";
import { executeSqliteQueryTakeFirstSync } from "../../infra/kysely-sync.js";
import { getSessionKysely } from "./session-accessor.sqlite-scope.js";
const transcriptReadFenceStorage = new AsyncLocalStorage();
export class SessionTranscriptReadFenceError extends Error {
    constructor(message) {
        super(message);
        this.name = "SessionTranscriptReadFenceError";
    }
}
export function runWithSessionTranscriptReadFence(receipt, run) {
    return receipt ? transcriptReadFenceStorage.run(receipt, run) : run();
}
function resolveSessionTranscriptReadFence(session) {
    const receipt = transcriptReadFenceStorage.getStore();
    return receipt?.agentId === session.agentId && receipt.sessionId === session.sessionId
        ? receipt
        : undefined;
}
export function resolveSqliteSessionTranscriptReadFence(params) {
    const receipt = resolveSessionTranscriptReadFence(params);
    if (!receipt) {
        return undefined;
    }
    if (receipt.role !== "user") {
        throw new SessionTranscriptReadFenceError(`Current-turn transcript admission is not a user message: ${receipt.entryId}`);
    }
    if (params.database.path !== receipt.storePath) {
        throw new SessionTranscriptReadFenceError("Current-turn transcript admission belongs to a different transcript store");
    }
    if (params.sessionKey !== undefined && params.sessionKey !== receipt.sessionKey) {
        throw new SessionTranscriptReadFenceError("Current-turn transcript admission belongs to a different session key");
    }
    const db = getSessionKysely(params.database.db);
    const boundary = executeSqliteQueryTakeFirstSync(params.database.db, db
        .selectFrom("transcript_event_identities as identity")
        .innerJoin("session_transcript_active_events as active", (join) => join
        .onRef("active.session_id", "=", "identity.session_id")
        .onRef("active.event_seq", "=", "identity.seq"))
        .innerJoin("transcript_events as event", (join) => join
        .onRef("event.session_id", "=", "identity.session_id")
        .onRef("event.seq", "=", "identity.seq"))
        .innerJoin("transcript_rewrite_watermarks as rewrite", (join) => join.onRef("rewrite.session_id", "=", "identity.session_id"))
        .select([
        "identity.seq",
        "identity.parent_id",
        "active.message_position",
        "rewrite.generation",
        "event.event_json",
    ])
        .where("identity.session_id", "=", params.sessionId)
        .where("identity.event_id", "=", receipt.entryId)
        .limit(1));
    if (boundary?.message_position === null || boundary?.message_position === undefined) {
        throw new SessionTranscriptReadFenceError(`Current-turn transcript admission is no longer a visible message: ${receipt.entryId}`);
    }
    if (boundary.generation !== receipt.generation ||
        boundary.seq !== receipt.rawSeq ||
        boundary.parent_id !== receipt.effectiveParentId ||
        boundary.message_position !== receipt.activeMessagePosition) {
        throw new SessionTranscriptReadFenceError(`Current-turn transcript admission identity changed: ${receipt.entryId}`);
    }
    const event = JSON.parse(boundary.event_json);
    if (event.type !== "message" || event.message?.role !== "user") {
        throw new SessionTranscriptReadFenceError(`Current-turn transcript admission is not a user message: ${receipt.entryId}`);
    }
    return {
        admission: receipt,
        beforeActiveMessagePosition: boundary.message_position,
        beforeRawSeq: boundary.seq,
    };
}
