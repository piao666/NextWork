import { AsyncLocalStorage } from "node:async_hooks";
const parentExecutionIdentityToken = new AsyncLocalStorage();
/** Scope exact parent evidence to the same local Gateway call as spawn authority. */
export function runWithGatewaySessionSpawnParentExecutionIdentity(token, run) {
    return token ? parentExecutionIdentityToken.run(token, run) : run();
}
export function getGatewaySessionSpawnParentExecutionIdentityToken() {
    return parentExecutionIdentityToken.getStore();
}
