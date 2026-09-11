import { resolveSqliteScope, toDatabaseOptions, } from "../config/sessions/session-accessor.sqlite-scope.js";
import { openOpenClawAgentDatabase, runOpenClawAgentWriteTransaction, } from "../state/openclaw-agent-db.js";
import { ensureMessageToolRunOutcomeSchema } from "../state/openclaw-agent-message-tool-outcome-schema.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "./kysely-sync.js";
const MESSAGE_TOOL_RUN_OUTCOME_MAX_ROWS = 10000;
/** Records one bounded completion fact for a message-tool-only run. */
export function recordMessageToolRunOutcome(params) {
    const values = {
        run_id: params.runId,
        session_key: params.sessionKey,
        agent_id: params.agentId,
        provider: params.provider,
        model: params.model,
        outcome: params.outcome,
        run_status: params.runStatus,
        occurred_at: params.occurredAt,
    };
    const databaseOptions = toDatabaseOptions(resolveSqliteScope(params));
    ensureMessageToolRunOutcomeSchema(openOpenClawAgentDatabase(databaseOptions).db);
    runOpenClawAgentWriteTransaction(({ db }) => {
        const agentDb = getNodeSqliteKysely(db);
        executeSqliteQuerySync(db, agentDb.insertInto("message_tool_run_outcomes").values(values));
        executeSqliteQuerySync(db, agentDb
            .deleteFrom("message_tool_run_outcomes")
            .where("id", "in", agentDb
            .selectFrom("message_tool_run_outcomes")
            .select("id")
            .orderBy("occurred_at", "desc")
            .orderBy("id", "desc")
            .limit(2147483647)
            .offset(MESSAGE_TOOL_RUN_OUTCOME_MAX_ROWS)));
    }, databaseOptions, { operationLabel: "message-tool.run-outcome.record" });
}
