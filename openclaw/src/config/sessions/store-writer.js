// Session store writes are serialized per store path to avoid lost updates.
import { runQueuedStoreWrite } from "../../shared/store-writer-queue.js";
import { WRITER_QUEUES } from "./store-writer-state.js";
export async function runExclusiveSessionStoreWrite(storePath, fn, opts = {}) {
    return await runQueuedStoreWrite({
        queues: WRITER_QUEUES,
        storePath,
        label: "runExclusiveSessionStoreWrite",
        fn,
        reentrant: opts.reentrant,
    });
}
