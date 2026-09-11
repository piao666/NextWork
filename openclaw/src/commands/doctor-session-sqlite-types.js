const SESSION_SQLITE_WARNING_ISSUE_CODES = new Set([
    "entry_invalid",
    "transcript_archive_failed",
    "transcript_malformed",
    "transcript_missing",
    "unreferenced_jsonl_archive_failed",
]);
export function isSessionSqliteMigrationWarning(issue) {
    return SESSION_SQLITE_WARNING_ISSUE_CODES.has(issue.code);
}
export function createDoctorSessionSqliteTargetReport(values) {
    return {
        archivedTranscriptFiles: [],
        archivedUnreferencedJsonlFiles: [],
        importedEntries: 0,
        importedTranscriptEvents: 0,
        issues: [],
        legacyEntries: 0,
        referencedTranscriptFiles: 0,
        sqliteEntries: 0,
        unreferencedJsonlFiles: [],
        validatedEntries: 0,
        validatedTranscriptEvents: 0,
        ...values,
    };
}
export function sumDoctorSessionSqliteTargets(targets, value) {
    return targets.reduce((total, target) => total + value(target), 0);
}
export function createDoctorSessionSqliteTotals(targets, values = {}) {
    const { archivedLegacyStoreFiles, reclaimedBytes } = values;
    const sqliteEntries = new Map();
    for (const target of targets) {
        sqliteEntries.set(target.sqlitePath, Math.max(sqliteEntries.get(target.sqlitePath) ?? 0, target.sqliteEntries));
    }
    return {
        ...(archivedLegacyStoreFiles === undefined ? {} : { archivedLegacyStoreFiles }),
        archivedTranscriptFiles: values.archivedTranscriptFiles ?? 0,
        archivedUnreferencedJsonlFiles: values.archivedUnreferencedJsonlFiles ?? 0,
        importedEntries: values.importedEntries ?? 0,
        importedTranscriptEvents: values.importedTranscriptEvents ?? 0,
        issues: sumDoctorSessionSqliteTargets(targets, (target) => target.issues.length),
        legacyEntries: values.legacyEntries ?? 0,
        ...(reclaimedBytes === undefined ? {} : { reclaimedBytes }),
        sqliteEntries: [...sqliteEntries.values()].reduce((total, count) => total + count, 0),
        targets: targets.length,
        unreferencedJsonlFiles: values.unreferencedJsonlFiles ?? 0,
        validatedEntries: values.validatedEntries ?? 0,
        validatedTranscriptEvents: values.validatedTranscriptEvents ?? 0,
    };
}
