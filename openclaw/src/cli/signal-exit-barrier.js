import { resolveGlobalSet } from "../shared/global-singleton.js";
// Gates let bounded mutations finish before signal cleanup begins; barriers
// then prevent one cleanup from exiting while another still owns state.
const activeBarriers = resolveGlobalSet(Symbol.for("openclaw.signalExitBarriers"), "close-and-restart");
const activeGates = resolveGlobalSet(Symbol.for("openclaw.signalExitGates"), "close-and-restart");
export function registerSignalExitGate(gate) {
    activeGates.add(gate);
    return () => activeGates.delete(gate);
}
export function registerSignalExitBarrier(barrier) {
    activeBarriers.add(barrier);
    return () => activeBarriers.delete(barrier);
}
export async function waitForSignalExitBarriers() {
    const gateResults = await Promise.allSettled(activeGates);
    const barrierResults = await Promise.allSettled([...activeBarriers].map((barrier) => barrier()));
    const failures = [...gateResults, ...barrierResults]
        .filter((result) => result.status === "rejected")
        .map((result) => result.reason);
    if (failures.length > 0) {
        throw new AggregateError(failures, "Signal exit cleanup failed");
    }
}
