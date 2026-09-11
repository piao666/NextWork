import { runSessionStartupMigration, } from "../config/sessions/startup-migration.js";
/** Await SQLite maintenance and projection repair before serving session history. */
export async function runStartupSessionMigration(params) {
    const databases = await runSessionStartupMigration(params);
    if (databases.length === 0) {
        return;
    }
    const reconcile = params.deps?.reconcileSessionTranscriptIndexes ??
        (await import("../config/sessions/session-transcript-reconcile.js"))
            .reconcileSessionTranscriptIndexes;
    let reconciledSessions = 0;
    for (const database of databases) {
        const result = await reconcile(database);
        reconciledSessions += result.reconciledSessions;
    }
    if (reconciledSessions > 0) {
        params.log.info(`session: rebuilt ${reconciledSessions} transcript projection(s) before serving history`);
    }
}
