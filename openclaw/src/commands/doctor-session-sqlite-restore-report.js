import { resolveSessionSqliteMigrationRunsDir, restoreSessionSqliteMigrationRuns, } from "./doctor-session-sqlite-migration-run.js";
import { readSqliteEntryCount, resolveTargetSqlitePath } from "./doctor-session-sqlite-readers.js";
import { createDoctorSessionSqliteTargetReport, createDoctorSessionSqliteTotals, } from "./doctor-session-sqlite-types.js";
export async function restoreDoctorSessionSqliteTargets(params) {
    const targetReports = params.targets.map((target) => createEmptyTargetReport(target));
    const trustedTargets = params.targets.map((target) => ({
        ...target,
        sqlitePath: resolveTargetSqlitePath(target),
    }));
    const restore = restoreSessionSqliteMigrationRuns({
        env: params.env,
        trustedTargets,
    });
    const reportTarget = targetReports[0] ??
        createSyntheticRestoreTargetReport(params.env, restore.manifestPaths[0] ?? resolveSessionSqliteMigrationRunsDir(params.env));
    reportTarget.restore = restore;
    reportTarget.issues.push(...restore.conflicts.map((conflict) => ({
        code: "restore_conflict",
        message: `${conflict.sourcePath}: ${conflict.reason}`,
    })));
    return summarizeRestoreReport(targetReports.length > 0 ? targetReports : [reportTarget]);
}
function createEmptyTargetReport(target) {
    return createDoctorSessionSqliteTargetReport({
        agentId: target.agentId,
        sqliteEntries: readSqliteEntryCount(target),
        sqlitePath: resolveTargetSqlitePath(target),
        storePath: target.storePath,
    });
}
function createSyntheticRestoreTargetReport(env, manifestPath) {
    return createDoctorSessionSqliteTargetReport({
        agentId: "restore",
        sqlitePath: "",
        storePath: manifestPath || resolveSessionSqliteMigrationRunsDir(env),
    });
}
function summarizeRestoreReport(targets) {
    return {
        mode: "restore",
        targets,
        totals: createDoctorSessionSqliteTotals(targets),
    };
}
