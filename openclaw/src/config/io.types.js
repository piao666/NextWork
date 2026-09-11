export const configWritePostCommitRollback = Symbol("configWritePostCommitRollback");
export class ConfigRuntimeRefreshError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = "ConfigRuntimeRefreshError";
    }
}
