import { saveCronJobsStore } from "../store.js";
export async function saveCronJobsStoreWithTransactionHooks(storePath, store, opts, transactionHooks) {
    await saveCronJobsStore(storePath, store, {
        ...opts,
        transactionHooks,
    });
}
