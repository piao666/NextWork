// Generic agent-event bridge machinery shared by the CLI runner's per-stream
// delivery bridges (assistant, reasoning, commentary, plan).
import { onAgentEventForRun } from "../../infra/agent-events.js";
export function createAgentEventDeliveryStartOrder() {
    let startTail = Promise.resolve();
    return {
        schedule: async (deliver) => {
            // Reserve at raw event receipt, then release at callback invocation. CLI streams drain
            // independently, so waiting for callback completion here would reorder later streams.
            const previousStart = startTail;
            let releaseStart;
            startTail = new Promise((resolve) => {
                releaseStart = resolve;
            });
            await previousStart;
            let delivery;
            try {
                delivery = deliver();
            }
            finally {
                releaseStart?.();
            }
            await delivery;
        },
    };
}
export function createAgentEventBridge(params) {
    const deliver = params.deliver;
    if (!deliver) {
        return {
            unsubscribe: () => undefined,
            drain: async () => undefined,
        };
    }
    let unsubscribed = false;
    let delivery = Promise.resolve();
    const rawUnsubscribe = onAgentEventForRun(params.runId, (evt) => {
        if (evt.runId !== params.runId) {
            return;
        }
        if (params.suppressed) {
            return;
        }
        const payload = params.read(evt);
        if (payload === undefined) {
            return;
        }
        if (!params.startOrder) {
            delivery = delivery.then(() => deliver(payload)).catch(() => undefined);
            return;
        }
        const scheduled = params.startOrder.schedule(() => deliver(payload)).catch(() => undefined);
        // Start ordering stays global; each bridge still owns and drains its callback completion.
        delivery = Promise.all([delivery, scheduled]).then(() => undefined);
    });
    return {
        unsubscribe() {
            if (unsubscribed) {
                return;
            }
            unsubscribed = true;
            rawUnsubscribe();
        },
        async drain() {
            await delivery;
        },
    };
}
