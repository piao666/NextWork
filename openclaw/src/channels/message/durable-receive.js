function normalizeDurableInboundReceiveId(id) {
    const normalized = id.trim();
    if (!normalized) {
        throw new Error("Durable inbound receive id cannot be empty");
    }
    return normalized;
}
/** Adapts the shared channel ingress queue to the durable receive journal API. */
export function createDurableInboundReceiveJournalFromQueue(options) {
    const prune = async (protectId) => {
        if (options.retention) {
            await options.queue.prune({
                ...options.retention,
                ...(protectId === undefined ? {} : { protectIds: [protectId] }),
            });
        }
    };
    return {
        accept: async (id, payload, acceptOptions) => {
            await prune();
            const result = await options.queue.enqueue(normalizeDurableInboundReceiveId(id), payload, {
                ...(acceptOptions?.metadata === undefined ? {} : { metadata: acceptOptions.metadata }),
                ...(acceptOptions?.receivedAt === undefined
                    ? {}
                    : { receivedAt: acceptOptions.receivedAt }),
            });
            await prune(normalizeDurableInboundReceiveId(id));
            if (result.kind === "accepted") {
                return { kind: "accepted", duplicate: false, record: result.record };
            }
            if (result.kind === "completed") {
                return { kind: "completed", duplicate: true, record: result.record };
            }
            if (result.kind === "pending" || result.kind === "claimed") {
                return { kind: "pending", duplicate: true, record: result.record };
            }
            return {
                kind: "pending",
                duplicate: true,
                record: {
                    id: result.record.id,
                    payload,
                    receivedAt: result.record.failedAt,
                    updatedAt: result.record.failedAt,
                    attempts: 0,
                },
            };
        },
        pending: async () => {
            await prune();
            return await options.queue.listPending({ limit: "all" });
        },
        complete: async (id, completeOptions) => {
            await options.queue.complete(normalizeDurableInboundReceiveId(id), {
                ...(completeOptions?.metadata === undefined ? {} : { metadata: completeOptions.metadata }),
                ...(completeOptions?.completedAt === undefined
                    ? {}
                    : { completedAt: completeOptions.completedAt }),
            });
            await prune(normalizeDurableInboundReceiveId(id));
        },
        release: async (id, releaseOptions) => {
            const released = await options.queue.release(normalizeDurableInboundReceiveId(id), {
                ...(releaseOptions?.lastError === undefined ? {} : { lastError: releaseOptions.lastError }),
                ...(releaseOptions?.releasedAt === undefined
                    ? {}
                    : { releasedAt: releaseOptions.releasedAt }),
            });
            await prune(normalizeDurableInboundReceiveId(id));
            return released;
        },
        deletePending: async (id) => {
            const deleted = await options.queue.delete(normalizeDurableInboundReceiveId(id));
            await prune();
            return deleted;
        },
    };
}
