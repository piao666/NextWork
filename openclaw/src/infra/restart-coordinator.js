import { getActiveGatewayRootWorkCount } from "../process/gateway-work-admission.js";
import { createGatewayActiveWorkSnapshot, } from "./gateway-active-work.js";
import { scheduleGatewaySigusr1Restart } from "./restart.js";
export function createSafeGatewayRestartPreflight(inspectors = {}) {
    const snapshot = createGatewayActiveWorkSnapshot({
        ...inspectors,
        // Restart RPC preflight itself owns a root. Count every other admitted
        // handoff so signal emission cannot split spawn from durable ownership.
        getRootRequests: inspectors.getRootRequests ?? (() => getActiveGatewayRootWorkCount({ excludeCurrent: true })),
        getSessionAdmissions: () => 0,
        getSessionMutations: () => 0,
        getChatRuns: () => 0,
        getQueuedTurns: () => 0,
        getTerminalPersistence: () => 0,
        getTerminalSessions: () => 0,
    });
    const counts = {
        queueSize: snapshot.counts.queueSize,
        pendingReplies: snapshot.counts.pendingReplies,
        embeddedRuns: snapshot.counts.embeddedRuns,
        cronRuns: snapshot.counts.cronRuns,
        backgroundExecSessions: snapshot.counts.backgroundExecSessions,
        rootRequests: snapshot.counts.rootRequests,
        activeTasks: snapshot.counts.activeTasks,
        totalActive: snapshot.counts.queueSize +
            snapshot.counts.pendingReplies +
            snapshot.counts.embeddedRuns +
            snapshot.counts.cronRuns +
            snapshot.counts.backgroundExecSessions +
            snapshot.counts.rootRequests +
            snapshot.counts.activeTasks,
    };
    const blockers = snapshot.blockers;
    const summary = blockers.length === 0
        ? "safe to restart now"
        : `restart deferred: ${blockers.map((blocker) => blocker.message).join("; ")}`;
    return {
        safe: counts.totalActive === 0,
        counts,
        blockers,
        summary,
    };
}
/** Schedule a gateway restart after collecting tracked active-work blockers. */
export function scheduleSafeGatewayRestart(opts = {}) {
    const preflight = createSafeGatewayRestartPreflight(opts.inspect);
    const skipDeferral = opts.skipDeferral === true;
    const restart = scheduleGatewaySigusr1Restart({
        delayMs: opts.delayMs ?? 0,
        reason: opts.reason ?? "gateway.restart.safe",
        ...(opts.preservePendingEmitHooks === true || skipDeferral
            ? { preservePendingEmitHooksOnDeferralBypass: true }
            : {}),
        ...(skipDeferral ? { skipDeferral: true } : {}),
    });
    const status = restart.coalesced
        ? "coalesced"
        : skipDeferral || preflight.safe
            ? "scheduled"
            : "deferred";
    return {
        ok: true,
        status,
        preflight,
        restart,
    };
}
