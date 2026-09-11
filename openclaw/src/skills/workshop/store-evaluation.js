import { executeSqliteQueryTakeFirstSync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { runOpenClawStateWriteTransaction } from "../../state/openclaw-state-db.js";
import { hashSkillProposalRevision } from "./revision-hash.js";
import { assertProposalId } from "./store-record.js";
import { appendSkillProposalEvent, listStoredSkillProposalEvents, } from "./store-sqlite-event.js";
import { parseSkillProposalRow, updateProposal } from "./store-sqlite-record.js";
import { databaseOptions, ensureSkillWorkshopSchema, } from "./store-sqlite-schema.js";
export function recordSkillProposalEvaluation(params) {
    assertProposalId(params.proposalId);
    ensureSkillWorkshopSchema(params.store);
    return runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely(db);
        const current = executeSqliteQueryTakeFirstSync(db, kysely
            .selectFrom("skill_workshop_proposals")
            .selectAll()
            .where("proposal_id", "=", params.proposalId));
        const record = current ? parseSkillProposalRow(current) : null;
        if (!current || !record) {
            throw new Error(`Skill proposal not found: ${params.proposalId}`);
        }
        if (record.status !== "pending" ||
            record.proposedVersion !== params.expectedProposedVersion ||
            hashSkillProposalRevision(record) !== params.expectedRevisionHash) {
            throw new Error("Skill proposal changed while evaluation was running; discard the stale evaluation and retry.");
        }
        const next = {
            ...record,
            updatedAt: params.evaluation.completedAt,
            evaluation: params.evaluation,
        };
        updateProposal(db, current, next);
        return {
            record: next,
            event: appendSkillProposalEvent(db, params.event),
        };
    }, databaseOptions(params.store), { operationLabel: "skill-workshop.proposal.evaluate" });
}
export function readSkillProposalEvents(input, options = {}) {
    return listStoredSkillProposalEvents(input, options);
}
