import { attachPluginInstallOwnerMigrations, resolvePluginInstallTransaction, resolvePluginInstallTransactionSink, settlePluginInstallTransactions, } from "./install-transaction.js";
import { PLUGIN_INSTALL_ERROR_CODE } from "./install.js";
import { disablePluginAfterUpdateFailure, repairOpenClawPeerLinksForNpmInstalls, } from "./update-config.js";
export function recordPluginUpdateFailure(params) {
    const options = params.options ?? {};
    const preserveInstalledPayload = options.code === PLUGIN_INSTALL_ERROR_CODE.NPM_METADATA_FAILURE &&
        options.installedPayloadRunnable === true;
    if (params.disableOnFailure && !params.dryRun && !preserveInstalledPayload) {
        const message = `Disabled "${params.pluginId}" after plugin update failure; OpenClaw will continue without it. ` +
            params.message;
        params.logger.warn?.(message);
        params.outcomes.push({
            pluginId: params.pluginId,
            status: "skipped",
            message,
            ...(options.channelFallback ? { channelFallback: options.channelFallback } : {}),
        });
        return {
            config: disablePluginAfterUpdateFailure(params.config, params.pluginId),
            changed: true,
        };
    }
    params.outcomes.push({
        pluginId: params.pluginId,
        status: "error",
        message: params.message,
        ...(options.channelFallback ? { channelFallback: options.channelFallback } : {}),
    });
    return { config: params.config, changed: false };
}
export function createPluginUpdateTransactionState(params) {
    return {
        transactions: [],
        installOwnerMigrations: {},
        transactionSink: resolvePluginInstallTransactionSink(params),
    };
}
export function recordPluginUpdateTransaction(state, result, pluginId, resolvedPluginId) {
    const transaction = resolvePluginInstallTransaction(result);
    if (transaction) {
        state.transactions.push(transaction);
        state.transactionSink?.push(transaction);
    }
    if (resolvedPluginId !== pluginId) {
        state.installOwnerMigrations[pluginId] = resolvedPluginId;
    }
}
export async function finalizePluginUpdateSummary(params) {
    let changed = params.changed;
    if (params.ranNpmInstaller) {
        try {
            changed =
                (await repairOpenClawPeerLinksForNpmInstalls({
                    config: params.config,
                    logger: params.logger,
                })) || changed;
        }
        catch (error) {
            await settlePluginInstallTransactions(params.transactionState.transactions, "rollback");
            throw error;
        }
    }
    const summary = { config: params.config, changed, outcomes: params.outcomes };
    return Object.keys(params.transactionState.installOwnerMigrations).length > 0
        ? attachPluginInstallOwnerMigrations(summary, params.transactionState.installOwnerMigrations)
        : summary;
}
