export class PluginBlobStoreError extends Error {
    code;
    operation;
    path;
    constructor(message, options) {
        super(message, { cause: options.cause });
        this.name = "PluginBlobStoreError";
        this.code = options.code;
        this.operation = options.operation;
        if (options.path) {
            this.path = options.path;
        }
    }
}
