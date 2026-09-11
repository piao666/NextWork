import { isSqliteSchemaVersionError } from "../../../infra/sqlite-user-version.js";
import { withExistingOpenClawStateDatabaseArtifactPreservingReadOnly } from "../../../state/openclaw-state-db-readonly.js";
export function assertCronStateSchemaSupported(env) {
    withExistingOpenClawStateDatabaseArtifactPreservingReadOnly(() => undefined, { env });
}
export function rethrowSqliteSchemaVersionError(error) {
    if (isSqliteSchemaVersionError(error)) {
        throw error;
    }
}
