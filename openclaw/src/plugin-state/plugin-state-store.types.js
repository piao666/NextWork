/** Typed error thrown for plugin-state validation and sqlite failures. */
export class PluginStateStoreError extends Error {
    code;
    operation;
    path;
    constructor(message, options) {
        super(message, { cause: options.cause });
        this.name = "PluginStateStoreError";
        this.code = options.code;
        this.operation = options.operation;
        if (options.path) {
            this.path = options.path;
        }
    }
}
