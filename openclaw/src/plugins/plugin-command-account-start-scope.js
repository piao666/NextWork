import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const PLUGIN_COMMAND_ACCOUNT_START_SCOPE_KEY = Symbol.for("openclaw.pluginCommandAccountStartScope");
const pluginCommandAccountStartScope = resolveGlobalSingleton(PLUGIN_COMMAND_ACCOUNT_START_SCOPE_KEY, () => new AsyncLocalStorage());
/** Runs one channel account startup lifetime with its catalog-retention owner. */
export function withPluginCommandAccountStartScope(scope, run) {
    return pluginCommandAccountStartScope.run(scope, run);
}
/** Marks the current account only when its startup channel matches the catalog provider. */
export function retainPluginCommandCatalogForCurrentAccount(channelId) {
    const scope = pluginCommandAccountStartScope.getStore();
    if (scope?.channelId === channelId) {
        scope.retainCatalog();
    }
}
