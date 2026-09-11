import path from "node:path";
import { safeParseJson } from "@openclaw/normalization-core";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "../../infra/kysely-sync.js";
import { parseSkillProposalRecord } from "./store-record.js";
import { openSkillWorkshopStore, } from "./store-sqlite-schema.js";
export function parseJson(value) {
    return value === null ? undefined : safeParseJson(value);
}
export function parseSkillProposalRow(row) {
    const record = parseSkillProposalRecord(parseJson(row.record_json));
    if (!record ||
        record.id !== row.proposal_id ||
        record.kind !== row.kind ||
        record.status !== row.status ||
        record.createdAt !== row.created_at ||
        record.updatedAt !== row.updated_at ||
        record.draftHash !== row.draft_hash ||
        record.origin?.agentId !== (row.origin_agent_id ?? undefined) ||
        record.origin?.sessionKey !== (row.origin_session_key ?? undefined) ||
        record.origin?.runId !== (row.origin_run_id ?? undefined) ||
        record.origin?.messageId !== (row.origin_message_id ?? undefined)) {
        return null;
    }
    return record;
}
export function readStoredProposal(proposalId, options = {}) {
    const { database, kysely } = openSkillWorkshopStore(options);
    const row = executeSqliteQueryTakeFirstSync(database.db, kysely.selectFrom("skill_workshop_proposals").selectAll().where("proposal_id", "=", proposalId));
    if (!row) {
        return null;
    }
    const record = parseSkillProposalRow(row);
    return record ? { record, row } : null;
}
function proposalRowValues(params) {
    const { record } = params;
    return {
        proposal_id: record.id,
        record_json: JSON.stringify(record),
        owner_agent_id: params.ownerAgentId,
        workspace_dir: path.resolve(params.workspaceDir),
        kind: record.kind,
        status: record.status,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        draft_hash: record.draftHash,
        origin_agent_id: record.origin?.agentId ?? null,
        origin_session_key: record.origin?.sessionKey ?? null,
        origin_run_id: record.origin?.runId ?? null,
        origin_message_id: record.origin?.messageId ?? null,
        applied_at: record.appliedAt ?? null,
        rejected_at: record.rejectedAt ?? null,
        quarantined_at: record.quarantinedAt ?? null,
        stale_at: record.staleAt ?? null,
        status_reason: record.statusReason ?? null,
        claim_released_time: params.claimReleasedTime,
    };
}
export function insertProposal(database, params) {
    const kysely = getNodeSqliteKysely(database);
    executeSqliteQuerySync(database, kysely
        .insertInto("skill_workshop_proposals")
        .values(proposalRowValues({ ...params, claimReleasedTime: null })));
}
export function updateProposal(database, current, record) {
    const kysely = getNodeSqliteKysely(database);
    const { proposal_id: _proposalId, ...values } = proposalRowValues({
        record,
        ownerAgentId: current.owner_agent_id,
        workspaceDir: current.workspace_dir,
        claimReleasedTime: current.claim_released_time,
    });
    executeSqliteQuerySync(database, kysely.updateTable("skill_workshop_proposals").set(values).where("proposal_id", "=", record.id));
}
