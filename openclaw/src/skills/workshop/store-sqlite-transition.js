import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { runOpenClawStateWriteTransaction } from "../../state/openclaw-state-db.js";
import { appendSkillProposalEvent, readStoredSkillProposalEvent, } from "./store-sqlite-event.js";
import { parseSkillProposalRow, readStoredProposal, updateProposal, } from "./store-sqlite-record.js";
import { databaseOptions, ensureSkillWorkshopSchema, } from "./store-sqlite-schema.js";
export function commitPendingSkillProposalTransition(params) {
    ensureSkillWorkshopSchema(params.store);
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        const current = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("skill_workshop_proposals")
            .selectAll()
            .where("proposal_id", "=", params.expected.id));
        const currentRecord = current ? parseSkillProposalRow(current) : null;
        if (!current ||
            !currentRecord ||
            currentRecord.status !== "pending" ||
            current.record_json !== JSON.stringify(params.expected)) {
            return {
                state: "conflict",
                ...(currentRecord ? { current: currentRecord } : {}),
            };
        }
        if (params.invalidateRollback) {
            executeSqliteQuerySync(db, kysely
                .deleteFrom("skill_workshop_proposal_rollbacks")
                .where("proposal_id", "=", params.expected.id));
        }
        updateProposal(db, current, params.record);
        return {
            state: "committed",
            event: appendSkillProposalEvent(db, params.event),
        };
    }, databaseOptions(params.store), { operationLabel: params.operationLabel });
}
export function readCommittedSkillProposalTransition(params) {
    const stored = readStoredProposal(params.record.id, params.store);
    if (!stored || stored.row.record_json !== JSON.stringify(params.record)) {
        return null;
    }
    const event = readStoredSkillProposalEvent(params.event.eventId, params.store);
    if (!event ||
        event.proposalId !== params.event.proposalId ||
        event.proposedVersion !== params.event.proposedVersion ||
        event.revisionHash !== params.event.revisionHash ||
        event.type !== params.event.type) {
        return null;
    }
    return { state: "committed", event };
}
