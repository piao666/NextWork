import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const placementComputer = resolveGlobalSingleton(Symbol.for("openclaw.sessionPlacementComputer"), () => new AsyncLocalStorage());
/** Absence means ordinary node routing; null explicitly withholds an unavailable placed desktop. */
export function resolveSessionPlacementComputer(run) {
    const context = placementComputer.getStore();
    return context
        ? run && run.runId === context.runId && context.isActive()
            ? context.bind(run)
            : null
        : undefined;
}
/** Select policy facts without opening a transport or activating a dormant sandbox. */
export function resolveSessionPlacementSandboxToolPolicy(policy, scope) {
    const context = placementComputer.getStore();
    return policy &&
        context &&
        scope.runId === context.runId &&
        scope.agentId === context.agentId &&
        context.isActive()
        ? (context.sandboxToolPolicy ?? policy)
        : policy;
}
export function withSessionPlacementComputer(context, run) {
    return placementComputer.run(context, run);
}
