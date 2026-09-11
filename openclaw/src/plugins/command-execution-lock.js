/** Per-registry command execution admission and retirement drain. */
import { AsyncLocalStorage } from "node:async_hooks";
import { isPluginRegistryRetired } from "./registry-lifecycle.js";
const executionStates = new WeakMap();
const executionContext = new AsyncLocalStorage();
function getExecutionState(registry) {
    const existing = executionStates.get(registry);
    if (existing) {
        return existing;
    }
    const created = { count: 0, waiters: [] };
    executionStates.set(registry, created);
    return created;
}
export function getPluginCommandExecutionCount(registry) {
    return executionStates.get(registry)?.count ?? 0;
}
function beginPluginCommandExecution(registry) {
    if (isPluginRegistryRetired(registry)) {
        return false;
    }
    getExecutionState(registry).count += 1;
    return true;
}
function endPluginCommandExecution(registry) {
    const state = getExecutionState(registry);
    if (state.count <= 0) {
        throw new Error("Plugin command execution lock is unbalanced.");
    }
    state.count -= 1;
    if (state.count !== 0) {
        return;
    }
    const waiters = state.waiters.splice(0);
    for (const resolve of waiters) {
        resolve();
    }
}
export function isPluginCommandExecutionActiveHere(registry) {
    return [...(executionContext.getStore() ?? [])].some((token) => token.registry === registry && token.active);
}
export async function withPluginCommandExecution(registry, run) {
    if (!beginPluginCommandExecution(registry)) {
        return { admitted: false };
    }
    const token = { registry, active: true };
    const active = new Set([...(executionContext.getStore() ?? [])].filter((inherited) => inherited.registry !== registry));
    active.add(token);
    try {
        return { admitted: true, value: await executionContext.run(active, run) };
    }
    finally {
        token.active = false;
        endPluginCommandExecution(registry);
    }
}
export async function waitForPluginCommandExecutions(registry) {
    const state = getExecutionState(registry);
    if (state.count === 0) {
        return;
    }
    await new Promise((resolve) => {
        state.waiters.push(resolve);
    });
}
