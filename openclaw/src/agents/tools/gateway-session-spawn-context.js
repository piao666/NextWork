import { AsyncLocalStorage } from "node:async_hooks";
const sessionSpawnContext = new AsyncLocalStorage();
/** Scope signed session-creation authority to one local Gateway tool call. */
export function runWithGatewaySessionSpawnContext(context, run) {
    return sessionSpawnContext.run(context, run);
}
export function getGatewaySessionSpawnContext() {
    return sessionSpawnContext.getStore();
}
