import { activeClaimKey } from "./ingress-drain-state.js";
function isPreAdoptionState(state) {
    return ((state.phase === "dispatching" || state.phase === "deferred") &&
        !state.guillotined &&
        !state.superseded);
}
/** Supersede every accepted pre-adoption claim on one lane, including released deferrals. */
export async function supersedeActiveStatesIfNeeded(params) {
    const states = new Set([...params.activeByClaim.values()].filter((state) => state.laneKey === params.laneKey && isPreAdoptionState(state)));
    const laneOwner = params.laneOwnerByKey.get(params.laneKey);
    if (laneOwner && isPreAdoptionState(laneOwner)) {
        states.add(laneOwner);
    }
    let supersededAny = false;
    for (const pending of states) {
        if (!(await params.shouldSupersedePending?.(params.candidate, pending.claim))) {
            continue;
        }
        // Revalidate after the async predicate so a late true cannot kill adopted or replaced work.
        if (params.activeByClaim.get(activeClaimKey(pending.claim)) !== pending ||
            !isPreAdoptionState(pending) ||
            (pending.occupiesLane && params.laneOwnerByKey.get(params.laneKey) !== pending)) {
            continue;
        }
        pending.superseded = true;
        params.clearStallTimer(pending);
        try {
            pending.abortController.abort(new Error("ingress-superseded"));
        }
        catch {
            // ignore
        }
        try {
            await pending.settleOnce(async () => {
                await params.completeClaim(pending.claim);
            });
        }
        catch (error) {
            params.log(`ingress drain: failed to tombstone superseded event ${pending.eventId}: ${params.formatError(error)}`);
        }
        supersededAny = true;
    }
    return supersededAny && !params.laneOwnerByKey.has(params.laneKey);
}
