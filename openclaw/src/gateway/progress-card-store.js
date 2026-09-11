import { readSessionProgressCard, writeSessionProgressCard, } from "../session-cards/progress-card-store.js";
import { withOpenClawAgentDatabaseReadOnly } from "../state/openclaw-agent-db-readonly.js";
import { runOpenClawAgentWriteTransaction } from "../state/openclaw-agent-db.js";
import { resolveGatewaySessionDatabase } from "./board-store.js";
export const progressCardStore = {
    get(sessionKey) {
        const resolved = resolveGatewaySessionDatabase(sessionKey);
        const result = withOpenClawAgentDatabaseReadOnly((database) => readSessionProgressCard(database.db, resolved.sessionKey), resolved);
        return result.found ? result.value : null;
    },
    put(sessionKey, input) {
        const resolved = resolveGatewaySessionDatabase(sessionKey);
        const result = runOpenClawAgentWriteTransaction((transactionDatabase) => writeSessionProgressCard(transactionDatabase.db, resolved.sessionKey, input), resolved, { operationLabel: "progress-card.put" });
        return "card" in result ? result : { card: null };
    },
};
