import { OPENCLAW_SQLITE_BUSY_TIMEOUT_MS } from "./openclaw-state-db-contract.js";
const DATABASE_VERIFY_CHILD_ARG = "--openclaw-database-verify-child";
function isVerifyTarget(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const target = value;
    return (typeof target.path === "string" &&
        (target.kind === "agent" || target.kind === "state") &&
        typeof target.label === "string");
}
function formatVerifyError(error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
async function verifyOpenClawDatabase(target) {
    const [sqlite, integrity, location] = await Promise.all([
        import("../infra/node-sqlite.js"),
        import("../infra/sqlite-integrity.js"),
        import("../infra/sqlite-readonly-location.js"),
    ]);
    let cleanup;
    let database;
    let result = await (async () => {
        try {
            const prepared = await location.prepareSqliteReadOnlyLocationInProcess(target.path);
            cleanup = prepared.cleanup;
            database = sqlite.openNodeSqliteDatabase(prepared.location, {
                readOnly: true,
            });
            database.exec(`PRAGMA busy_timeout = ${OPENCLAW_SQLITE_BUSY_TIMEOUT_MS};`);
            integrity.assertSqliteIntegrity(database, target.label);
            return { path: target.path, ok: true };
        }
        catch (error) {
            const terminal = error instanceof Error && integrity.isTerminalSqliteIntegrityError(error);
            return {
                path: target.path,
                ok: false,
                error: formatVerifyError(error),
                terminal,
            };
        }
    })();
    try {
        database?.close();
    }
    catch (error) {
        if (result.ok) {
            result = {
                path: target.path,
                ok: false,
                error: formatVerifyError(error),
                terminal: false,
            };
        }
    }
    finally {
        cleanup?.();
    }
    return result;
}
/** Verify database files serially so large agent scans never compete for I/O. */
export async function verifyOpenClawDatabases(targets) {
    const results = [];
    for (const target of targets) {
        results.push(await verifyOpenClawDatabase(target));
    }
    return results;
}
// This module is also imported for its verifier function. Only the dedicated
// child may consume and disconnect the process-wide IPC channel.
const sendToParent = process.argv[2] === DATABASE_VERIFY_CHILD_ARG ? process.send?.bind(process) : undefined;
if (sendToParent) {
    process.once("message", (message) => {
        void (async () => {
            try {
                const targets = Array.isArray(message) ? message.filter(isVerifyTarget) : [];
                const results = await verifyOpenClawDatabases(targets);
                await new Promise((resolve, reject) => {
                    sendToParent(results, (error) => {
                        if (error) {
                            reject(error);
                        }
                        else {
                            resolve();
                        }
                    });
                });
            }
            catch {
                process.exitCode = 1;
            }
            finally {
                process.disconnect?.();
            }
        })();
    });
}
