import { prepareCompaction, } from "../../../packages/agent-core/src/harness/compaction/compaction.js";
/** Plans manual compaction without aborting or otherwise mutating the active session. */
export function preflightManualSessionCompaction(pathEntries, settings) {
    const initial = prepareCompaction(pathEntries, settings);
    if (!initial.ok) {
        throw initial.error;
    }
    let preparation = initial.value;
    if (!preparation) {
        // Explicit manual compaction uses the smallest valid history rather than
        // treating a session that fits the configured keep budget as a no-op.
        const smallest = prepareCompaction(pathEntries, { ...settings, keepRecentTokens: 0 });
        if (!smallest.ok) {
            throw smallest.error;
        }
        preparation = smallest.value;
    }
    if (preparation) {
        return { compactable: true, preparation };
    }
    return {
        compactable: false,
        reason: pathEntries.at(-1)?.type === "compaction"
            ? "Already compacted"
            : "Nothing to compact (session too small)",
    };
}
