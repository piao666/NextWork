import { AsyncLocalStorage } from "node:async_hooks";
const preparedReplyDispatchRuntime = new AsyncLocalStorage();
/** Keeps the configured Gateway generation request-scoped without widening the public resolver. */
function runWithPreparedReplyDispatchRuntime(runtime, run) {
    return preparedReplyDispatchRuntime.run(runtime, run);
}
export function bindPreparedReplyDispatchRuntime(runtime, run) {
    return (...args) => runWithPreparedReplyDispatchRuntime(runtime, () => run(...args));
}
export function getPreparedReplyDispatchRuntime() {
    return preparedReplyDispatchRuntime.getStore();
}
