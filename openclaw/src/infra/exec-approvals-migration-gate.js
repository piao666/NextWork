// Blocks runtime use while retired exec approval state still awaits Doctor import.
import fs from "node:fs";
import path from "node:path";
import { resolveExecApprovalsPath } from "./exec-approvals-config.js";
const DOCTOR_CLAIM_SUFFIX = ".doctor-importing";
// Doctor usually runs in another process, so cache only the steady-state absence;
// a present verdict must be re-probed on the next attempt after Doctor finishes.
const legacyAbsenceCache = new Set();
/**
 * Doctor repairs whichever state directory its own environment resolves to, so a bare
 * `openclaw doctor --fix` repairs the default root while a scoped install stays blocked.
 * Name the directory whenever this process is scoped to a non-default one. Say it in
 * prose rather than as a `VAR=value cmd` one-liner, which no Windows shell accepts.
 */
function doctorFixInstruction(filePath) {
    const command = "Run `openclaw doctor --fix`";
    return process.env.OPENCLAW_STATE_DIR?.trim()
        ? `${command} with OPENCLAW_STATE_DIR set to ${path.dirname(filePath)}`
        : command;
}
export class ExecApprovalsMigrationRequiredError extends Error {
    constructor(filePath) {
        super(`Legacy exec approvals exist at ${filePath}. ${doctorFixInstruction(filePath)} before using exec approvals.`);
        this.name = "ExecApprovalsMigrationRequiredError";
    }
}
function pathMayExist(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    }
    catch (error) {
        return error.code !== "ENOENT";
    }
}
/** Refuse runtime access until Doctor owns the one-time legacy import. */
export function assertNoPendingLegacyExecApprovals(options = {}) {
    const sourcePath = resolveExecApprovalsPath();
    if (legacyAbsenceCache.has(sourcePath)) {
        return;
    }
    const probe = options.pathMayExist ?? pathMayExist;
    // Bound both Doctor rename directions: source -> claim and claim -> source.
    const sourceBefore = probe(sourcePath);
    const claim = probe(`${sourcePath}${DOCTOR_CLAIM_SUFFIX}`);
    const sourceAfter = probe(sourcePath);
    if (sourceBefore || claim || sourceAfter) {
        throw new ExecApprovalsMigrationRequiredError(sourcePath);
    }
    legacyAbsenceCache.add(sourcePath);
}
export function resetExecApprovalsMigrationGateForTest() {
    legacyAbsenceCache.clear();
}
