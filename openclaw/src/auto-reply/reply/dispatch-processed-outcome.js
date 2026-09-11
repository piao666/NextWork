// Channel-internal seam carrying a dispatch's terminal processed outcome to the turn kernel.
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const DISPATCH_PROCESSED_OUTCOME_SINK_KEY = Symbol.for("openclaw.dispatchProcessedOutcomeSink");
const dispatchProcessedOutcomeSink = resolveGlobalSingleton(DISPATCH_PROCESSED_OUTCOME_SINK_KEY, () => new AsyncLocalStorage());
/**
 * Runs a channel turn's dispatch under a sink so its terminal outcome can attribute
 * zero-count warnings without widening the plugin-visible dispatch result contract.
 */
export async function withDispatchProcessedOutcomeSink(run) {
    const sink = {};
    const result = await dispatchProcessedOutcomeSink.run(sink, run);
    return { result, processedOutcome: sink.current };
}
/** Records the dispatch's terminal outcome for the surrounding channel turn, if any. */
export function noteDispatchProcessedOutcome(note) {
    const sink = dispatchProcessedOutcomeSink.getStore();
    if (sink) {
        sink.current = note;
    }
}
