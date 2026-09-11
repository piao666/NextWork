// Receipt lookup and source-removal bookkeeping for legacy workspace migration.
import { readLegacyMigrationReceipt, resolveLegacyMigrationSourceKey, } from "./state-migrations.receipts.js";
export { markLegacyMigrationSourceRemoved } from "./state-migrations.receipts.js";
export function resolveWorkspaceMigrationSourceKey(source) {
    return resolveLegacyMigrationSourceKey(`workspace-${source.kind}`, source.sourcePath, source.workspaceKey);
}
export function readReceipt(source, env) {
    const receipt = readLegacyMigrationReceipt(resolveWorkspaceMigrationSourceKey(source), env);
    return receipt
        ? {
            sourceKey: receipt.sourceKey,
            sha256: receipt.sourceSha256,
            removedSource: receipt.removedSource,
        }
        : null;
}
