import { incrementCompactionCount } from "../../auto-reply/reply/session-updates.js";
function hasSameCompactionWriter(previous, current) {
    // Physical session IDs may rotate while the binding and retained writer stay fixed.
    return (previous !== undefined &&
        previous.agentId === current.agentId &&
        previous.sessionKey === current.sessionKey &&
        previous.storePath === current.storePath &&
        previous.lifecycleRevision === current.lifecycleRevision &&
        previous.activeWriterRunId === current.activeWriterRunId);
}
/** Keeps command context observations and completed counts on their original writer. */
export function createCommandCompactionAccounting(params) {
    let accounting;
    return {
        get fact() {
            return accounting;
        },
        beginCandidate() {
            if (accounting) {
                // Only an ordered fact from this candidate can restore current context.
                accounting = { ...accounting, currentContextSnapshot: { tokens: undefined } };
            }
            let candidateFact;
            return {
                observe: (fact) => {
                    if (fact?.kind === "durable" &&
                        fact.count === 0 &&
                        accounting &&
                        !hasSameCompactionWriter(accounting.target, fact.target)) {
                        return;
                    }
                    candidateFact = fact;
                    if (fact?.kind === "durable") {
                        // The first model-only fact binds finalization; later unrelated zeros cannot rebind it.
                        params.onDurableFact(fact);
                    }
                },
                async finish(sessionEntry) {
                    const fact = candidateFact;
                    if (fact?.kind !== "durable") {
                        return;
                    }
                    const carriedCount = hasSameCompactionWriter(accounting?.target, fact.target)
                        ? (accounting?.count ?? 0)
                        : 0;
                    // A writer-only fallback cannot refresh context after an earlier compaction.
                    const currentContextSnapshot = fact.currentContextSnapshot ??
                        (carriedCount > 0 ? accounting?.currentContextSnapshot : undefined);
                    accounting = { ...fact, count: carriedCount + fact.count, currentContextSnapshot };
                    if (fact.count > 0 && params.persistCounts) {
                        await incrementCompactionCount({
                            agentId: fact.target.agentId,
                            sessionEntry,
                            sessionStore: params.sessionStore,
                            sessionKey: fact.target.sessionKey,
                            storePath: fact.target.storePath,
                            expectedSession: fact.target,
                            amount: fact.count,
                            tokensAfter: fact.currentContextSnapshot?.tokens,
                        });
                        params.refreshSessionEntry(fact.target.sessionKey);
                    }
                },
            };
        },
    };
}
