import { collectEntriesForBranchSummaryFromBranches, generateBranchSummary as generateBranchSummaryCore, prepareBranchEntries, } from "../../runtime/index.js";
import { createCompactionRuntime } from "./runtime.js";
export { prepareBranchEntries };
/** Collects entries that differ between two session branches for summarization. */
export function collectEntriesForBranchSummary(session, oldLeafId, targetId) {
    if (!oldLeafId) {
        return { entries: [], commonAncestorId: null };
    }
    const oldBranch = session.getBranch(oldLeafId);
    const targetPath = session.getBranch(targetId);
    return collectEntriesForBranchSummaryFromBranches(oldBranch, targetPath);
}
/** Generates a human-readable branch summary through the shared agent-core runtime. */
export async function generateBranchSummary(entries, options) {
    const { usageSink, ...summaryOptions } = options;
    const result = await generateBranchSummaryCore(entries, {
        runtime: createCompactionRuntime(usageSink),
        ...summaryOptions,
    });
    if (result.ok) {
        return result.value;
    }
    if (result.error.code === "aborted") {
        return { aborted: true, error: result.error.message };
    }
    return { error: result.error.message };
}
