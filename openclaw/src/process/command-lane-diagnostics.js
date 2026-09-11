// Bounded diagnostics composition over the command queue's lane totals.
// Static lanes get full snapshots; per-session (dynamic) lanes collapse into
// one aggregate so a saturation snapshot can never become an unbounded payload.
import { getCommandLaneSnapshot, listCommandLaneTotals, } from "./command-queue.js";
import { STATIC_COMMAND_LANES } from "./lanes.js";
const STATIC_COMMAND_LANE_SET = new Set(STATIC_COMMAND_LANES);
export function getCommandLaneDiagnostics() {
    const lanes = [...STATIC_COMMAND_LANES].toSorted().map((lane) => getCommandLaneSnapshot(lane));
    const dynamic = {
        laneCount: 0,
        activeCount: 0,
        queuedCount: 0,
        queuedLaneCount: 0,
    };
    for (const totals of listCommandLaneTotals()) {
        if (STATIC_COMMAND_LANE_SET.has(totals.lane)) {
            continue;
        }
        dynamic.laneCount += 1;
        dynamic.activeCount += totals.activeCount;
        dynamic.queuedCount += totals.queuedCount;
        if (totals.queuedCount > 0) {
            dynamic.queuedLaneCount += 1;
        }
    }
    return { lanes, dynamic: dynamic.laneCount > 0 ? dynamic : null };
}
