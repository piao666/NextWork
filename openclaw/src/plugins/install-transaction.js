const PLUGIN_INSTALL_TRANSACTION = Symbol.for("openclaw.pluginInstallTransaction");
const PLUGIN_INSTALL_TRANSACTION_REQUEST = Symbol.for("openclaw.pluginInstallTransactionRequest");
const PLUGIN_INSTALL_OWNER_MIGRATIONS = Symbol.for("openclaw.pluginInstallOwnerMigrations");
export function attachPluginInstallTransaction(result, transaction) {
    Object.defineProperty(result, PLUGIN_INSTALL_TRANSACTION, {
        configurable: false,
        enumerable: true,
        value: transaction,
    });
    return result;
}
export function resolvePluginInstallTransaction(result) {
    return result[PLUGIN_INSTALL_TRANSACTION];
}
export function requestDeferredPluginInstall(params, transactionSink) {
    Object.defineProperty(params, PLUGIN_INSTALL_TRANSACTION_REQUEST, {
        configurable: false,
        enumerable: true,
        value: {
            deferCommit: true,
            ...(transactionSink ? { transactionSink } : {}),
        },
    });
    return params;
}
export function copyPluginInstallTransactionRequest(source, target) {
    const request = resolvePluginInstallTransactionRequest(source);
    return request ? requestDeferredPluginInstall(target, request.transactionSink) : target;
}
function resolvePluginInstallTransactionRequest(params) {
    return params[PLUGIN_INSTALL_TRANSACTION_REQUEST];
}
export function isPluginInstallCommitDeferred(params) {
    return resolvePluginInstallTransactionRequest(params)?.deferCommit === true;
}
export function resolvePluginInstallTransactionSink(params) {
    return resolvePluginInstallTransactionRequest(params)?.transactionSink;
}
export function attachPluginInstallOwnerMigrations(result, migrations) {
    Object.defineProperty(result, PLUGIN_INSTALL_OWNER_MIGRATIONS, {
        configurable: false,
        enumerable: true,
        value: migrations,
    });
    return result;
}
export function resolvePluginInstallOwnerMigrations(result) {
    return result[PLUGIN_INSTALL_OWNER_MIGRATIONS];
}
export async function settlePluginInstallTransactions(transactions, action) {
    const ordered = action === "rollback" ? transactions.toReversed() : transactions;
    const errors = [];
    for (const transaction of ordered) {
        try {
            await transaction[action]();
        }
        catch (error) {
            errors.push(error);
        }
    }
    if (errors.length > 0) {
        throw new AggregateError(errors, `Plugin install transaction ${action} failed`);
    }
}
