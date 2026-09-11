import { existsSync } from "node:fs";
import { runOpenClawStateWriteTransaction, } from "./openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "./openclaw-state-db.paths.js";
/** Records an explicit non-Claw claim through the canonical package owner. */
export function markClawPackageIndependentlyOwned(artifact, options = {}) {
    const databasePath = options.path ?? resolveOpenClawStateSqlitePath(options.env ?? process.env);
    if (!existsSync(databasePath)) {
        return 0;
    }
    const nowMs = options.nowMs ?? Date.now();
    try {
        return runOpenClawStateWriteTransaction(({ db }) => {
            const workspaceScope = artifact.kind === "skill"
                ? `AND agent_id IN (
             SELECT agent_id FROM claw_installs WHERE workspace = @workspace
           )`
                : "";
            const versionScope = artifact.version ? "AND package_version = @package_version" : "";
            const statement = db /* sqlite-allow-raw: record a current non-Claw package owner after direct install. */
                .prepare(`UPDATE claw_package_refs
            SET independent_owner = 1, updated_at_ms = @updated_at_ms
          WHERE package_kind = @package_kind
            AND package_source = @package_source
            AND package_ref = @package_ref
            ${versionScope}
            AND independent_owner <> 1
            ${workspaceScope}`);
            const bindings = {
                package_kind: artifact.kind,
                package_source: artifact.source,
                package_ref: artifact.ref,
                updated_at_ms: nowMs,
            };
            if (artifact.version) {
                bindings.package_version = artifact.version;
            }
            if (artifact.kind === "skill") {
                bindings.workspace = artifact.workspace ?? "";
            }
            const result = statement.run(bindings);
            return Number(result.changes);
        }, options);
    }
    catch {
        // The canonical install already succeeded. Removal also checks its newer owner timestamp.
        return 0;
    }
}
