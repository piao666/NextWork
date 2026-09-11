import { AsyncLocalStorage } from "node:async_hooks";
const activeToolExecution = new AsyncLocalStorage();
export function getAgentToolExecutionContext() {
    return activeToolExecution.getStore();
}
export function runWithAgentToolExecutionContext(context, run) {
    return activeToolExecution.run(context, run);
}
