import path from "node:path";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { logWarn } from "../../logger.js";
import { runOpenClawStateWriteTransaction } from "../../state/openclaw-state-db.js";
import { parseSkillProposalRow } from "./store-sqlite-record.js";
import { databaseOptions, ensureSkillWorkshopSchema, openSkillWorkshopStore, } from "./store-sqlite-schema.js";
function setWorkshopOwnershipClaimRelease(database, workspaceDir, skillDirs, releaseTime) {
    const targetDirs = new Set(skillDirs.map((skillDir) => path.resolve(skillDir)));
    if (targetDirs.size === 0) {
        return;
    }
    const kysely = getNodeSqliteKysely(database);
    const rows = executeSqliteQuerySync(database, kysely
        .selectFrom("skill_workshop_proposals")
        .selectAll()
        .where("workspace_dir", "=", path.resolve(workspaceDir))
        .where("kind", "=", "create")
        .where("status", "=", "applied")).rows;
    const proposalIds = rows.flatMap((row) => {
        const record = parseSkillProposalRow(row);
        return record && targetDirs.has(path.resolve(record.target.skillDir)) ? [record.id] : [];
    });
    if (proposalIds.length === 0) {
        return;
    }
    executeSqliteQuerySync(database, kysely
        .updateTable("skill_workshop_proposals")
        .set({ claim_released_time: releaseTime })
        .where("proposal_id", "in", proposalIds));
}
function writeWorkshopOwnershipClaims(workspaceDir, claimedSkillDirs, releasedSkillDirs, releaseTime, options) {
    const claimedDirs = new Set(claimedSkillDirs.map((skillDir) => path.resolve(skillDir)));
    const releasedDirs = releasedSkillDirs.filter((skillDir) => !claimedDirs.has(path.resolve(skillDir)));
    if (claimedDirs.size === 0 && releasedDirs.length === 0) {
        return;
    }
    ensureSkillWorkshopSchema(options);
    runOpenClawStateWriteTransaction(({ db }) => {
        setWorkshopOwnershipClaimRelease(db, workspaceDir, releasedDirs, releaseTime);
        setWorkshopOwnershipClaimRelease(db, workspaceDir, [...claimedDirs], null);
    }, databaseOptions(options));
}
export function releaseWorkshopOwnershipClaims(workspaceDir, skillDirs, releaseTime, options = {}) {
    writeWorkshopOwnershipClaims(workspaceDir, [], skillDirs, releaseTime, options);
}
export function restoreWorkshopOwnershipClaims(workspaceDir, skillDirs, resultSkillDirs, releaseTime, options = {}) {
    writeWorkshopOwnershipClaims(workspaceDir, skillDirs, resultSkillDirs, releaseTime, options);
}
export function restoreWorkshopOwnershipClaimsBestEffort(workspaceDir, skillDirs, options = {}) {
    try {
        writeWorkshopOwnershipClaims(workspaceDir, skillDirs, [], 0, options);
    }
    catch (error) {
        logWarn(`skill-workshop: failed to reclaim ownership after rollback: ${String(error)}`);
    }
}
/** Paths claimed by a successfully applied Workshop create proposal. */
export function listWorkshopOwnedSkillDirs(workspaceDir, options = {}) {
    const { database, kysely } = openSkillWorkshopStore(options);
    const rows = executeSqliteQuerySync(database.db, kysely
        .selectFrom("skill_workshop_proposals")
        .selectAll()
        .where("workspace_dir", "=", path.resolve(workspaceDir))
        .where("kind", "=", "create")
        .where("status", "=", "applied")
        .where("claim_released_time", "is", null)).rows;
    // Unknown provenance fails closed to user-owned; only an applied create proves ownership.
    return new Set(rows.flatMap((row) => {
        const record = parseSkillProposalRow(row);
        return record ? [path.resolve(record.target.skillDir)] : [];
    }));
}
export function isWorkshopOwnedSkillDir(workspaceDir, skillDir, options = {}) {
    return listWorkshopOwnedSkillDirs(workspaceDir, options).has(path.resolve(skillDir));
}
