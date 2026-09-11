export function createPluginStateErrorReporter(getRuntime, plugin, feature, message, formatError = (error) => ({ error: String(error) })) {
    return (error) => {
        try {
            getRuntime()?.logging.getChildLogger({ plugin, feature }).warn(message, formatError(error));
        }
        catch {
            // State fallback must remain available even when logger setup or formatting fails.
        }
    };
}
export { configureSqliteConnectionPragmas } from "../infra/sqlite-wal.js";
export { migrateSqliteSchemaToStrict, } from "../infra/sqlite-strict.js";
