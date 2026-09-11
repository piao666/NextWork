/** Per-session async queue wrapper used by ACP manager operations. */
import { KeyedAsyncQueue } from "../../plugin-sdk/keyed-async-queue.js";
/** Per-session async queue that serializes ACP runtime operations and exposes queue depth. */
export class SessionActorQueue {
    queue = new KeyedAsyncQueue();
    pendingBySession = new Map();
    getTotalPendingCount() {
        let total = 0;
        for (const count of this.pendingBySession.values()) {
            total += count;
        }
        return total;
    }
    async run(actorKey, op) {
        return this.queue.enqueue(actorKey, op, {
            onEnqueue: () => {
                this.pendingBySession.set(actorKey, (this.pendingBySession.get(actorKey) ?? 0) + 1);
            },
            onSettle: () => {
                // Keep queue-depth accounting symmetric with enqueue even when operations reject.
                const pending = (this.pendingBySession.get(actorKey) ?? 1) - 1;
                if (pending <= 0) {
                    this.pendingBySession.delete(actorKey);
                }
                else {
                    this.pendingBySession.set(actorKey, pending);
                }
            },
        });
    }
}
