import { AsyncLocalStorage } from "node:async_hooks";
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
const activeRingZeroTools = new AsyncLocalStorage();
class HostScopedAgentToolAuthorizationError extends Error {
    status = 403;
    constructor(message) {
        super(message);
        this.name = "HostScopedAgentToolAuthorizationError";
    }
}
function bindToolToScope(tool, scope) {
    const execute = tool.execute;
    return {
        ...tool,
        execute: async (toolCallId, params, signal, onUpdate) => {
            // Plugins receive executable tool handles, so revoking discovery alone
            // is insufficient. Possession remains valid while the harness promise is
            // active because SDK callbacks can run on async resources created outside
            // this ALS store; every retained handle fails after run settlement.
            if (!scope.active) {
                throw new HostScopedAgentToolAuthorizationError(`host-scoped tool "${tool.name}" is no longer authorized for this run`);
            }
            return await execute(toolCallId, params, signal, onUpdate);
        },
    };
}
/**
 * Bind host-owned tools to one selected harness run. The SDK reads this scope
 * during tool construction, so plugins never receive private authority objects.
 */
export function runWithAgentRingZeroTools(tools, run) {
    const scope = { active: true, tools: [] };
    scope.tools = tools.map((tool) => bindToolToScope(tool, scope));
    try {
        const result = activeRingZeroTools.run(scope, run);
        if (isPromiseLike(result)) {
            return Promise.resolve(result).finally(() => {
                scope.active = false;
            });
        }
        scope.active = false;
        return result;
    }
    catch (error) {
        scope.active = false;
        throw error;
    }
}
/** Read the host-owned tools bound to the current harness run. */
export function getActiveAgentRingZeroTools() {
    const scope = activeRingZeroTools.getStore();
    return scope?.active === true ? scope.tools : [];
}
export function mergeAgentRingZeroTools(ringZeroTools, tools) {
    if (ringZeroTools.length === 0) {
        return tools;
    }
    const reservedNames = new Set(ringZeroTools.map((tool) => tool.name));
    return [...ringZeroTools, ...tools.filter((tool) => !reservedNames.has(tool.name))];
}
/**
 * Read a host-owned tool fact for the current run. This does not activate or
 * grant a tool; only the host can bind executable authority to the run scope.
 */
export function isHostScopedAgentToolActive(toolName) {
    const normalizedName = toolName.trim().toLowerCase();
    return (normalizedName.length > 0 &&
        getActiveAgentRingZeroTools().some((tool) => tool.name.trim().toLowerCase() === normalizedName));
}
