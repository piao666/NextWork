import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
// Runtime chunks share one provider. The identity guard keeps an older gateway
// shutdown from clearing a newer lifecycle's admission gate.
const state = resolveGlobalSingleton(Symbol.for("openclaw.sessionPlacementAdmissionState"), () => ({}));
// Carry exact local-turn cleanup until the embedded handle captures it; never recover by session id.
const forcedTerminalSettlement = resolveGlobalSingleton(Symbol.for("openclaw.sessionPlacementForcedTerminalSettlement"), () => new AsyncLocalStorage());
export function withSessionPlacementForcedTerminalSettlement(settle, task) {
    return forcedTerminalSettlement.run(settle, task);
}
export function resolveSessionPlacementForcedTerminalSettlement() {
    return forcedTerminalSettlement.getStore();
}
export function installSessionPlacementAdmissionProvider(provider) {
    state.provider = provider;
    return () => {
        if (state.provider === provider) {
            state.provider = undefined;
        }
    };
}
/** Captures the exact placement owner, including standalone absence, before awaited work. */
export function captureSessionPlacementCompactionSuccessorAssertion() {
    const provider = state.provider;
    return (params) => {
        if (state.provider !== provider) {
            throw new Error("session placement owner changed during compaction successor acceptance");
        }
        provider?.assertCompactionSuccessorAllowed(params);
    };
}
export async function withSessionPlacementTurnAdmission(claim, params, task, onAdmitted) {
    let admitted = false;
    const admitTurn = () => {
        if (admitted) {
            return;
        }
        admitted = true;
        onAdmitted?.();
    };
    // Providers may execute locally or remotely; both must release queue ownership
    // only when their actual execution path has acquired its placement claim.
    const runAdmittedLocalTurn = () => {
        admitTurn();
        return task();
    };
    const provider = state.provider;
    if (!provider) {
        return await runAdmittedLocalTurn();
    }
    return await provider.executeTurn(claim, params, runAdmittedLocalTurn, admitTurn);
}
export async function withLocalSessionPlacementTurnAdmission(claim, task) {
    const provider = state.provider;
    if (!provider) {
        return await task();
    }
    return await provider.executeLocalTurn(claim, task);
}
/** Resolves an authoritative sandbox only when the live placement owns remote execution. */
export async function resolveSessionPlacementSandbox(params) {
    return (await state.provider?.resolveSandbox?.(params)) ?? null;
}
/** The current placement owner alone can settle a proven terminal worker turn. */
export function recoverTerminalSessionPlacementTurn(session) {
    return state.provider?.recoverTerminalTurn?.(session);
}
