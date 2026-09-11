/** Converts a steer outcome into the shared delivery result shape. */
function mapSteerOutcomeToDeliveryResult(outcome) {
    if (outcome.status === "steered") {
        return {
            delivered: true,
            path: "steered",
            deliveredAt: outcome.deliveredAt,
            enqueuedAt: outcome.enqueuedAt,
        };
    }
    if (outcome.status === "source_owner_changed") {
        return {
            delivered: false,
            path: "none",
            reason: "source_owner_changed",
            error: "subagent source lifecycle changed before completion delivery",
            terminal: true,
            disposition: "intentional_non_delivery",
        };
    }
    return {
        delivered: false,
        path: "none",
        ...(outcome.status === "dropped" ? { reason: "steer_dropped" } : {}),
    };
}
/** Runs the ordered steer/direct announcement delivery strategy. */
export async function runSubagentAnnounceDispatch(params) {
    const phases = [];
    const appendPhase = (phase, result) => {
        phases.push({
            phase,
            delivered: result.delivered,
            path: result.path,
            deliveredAt: result.deliveredAt,
            enqueuedAt: result.enqueuedAt,
            ...(result.reason ? { reason: result.reason } : {}),
            error: result.error,
        });
    };
    const withPhases = (result) => ({
        ...result,
        phases,
    });
    if (params.signal?.aborted) {
        return withPhases({
            delivered: false,
            path: "none",
        });
    }
    if (params.requireDirectDelivery) {
        // Settle synthesis needs its own delivery turn; steering can inherit a
        // message-tool-only completion turn and silently suppress the final reply.
        const primaryDirect = await params.direct();
        appendPhase("direct-primary", primaryDirect);
        return withPhases(primaryDirect);
    }
    if (!params.expectsCompletionMessage) {
        const primarySteerOutcome = await params.steer();
        const primarySteer = mapSteerOutcomeToDeliveryResult(primarySteerOutcome);
        appendPhase("steer-primary", primarySteer);
        if (primarySteer.delivered) {
            return withPhases(primarySteer);
        }
        if (primarySteer.terminal) {
            return withPhases(primarySteer);
        }
        if (primarySteerOutcome.status === "dropped") {
            return withPhases(primarySteer);
        }
        const primaryDirect = await params.direct();
        appendPhase("direct-primary", primaryDirect);
        return withPhases(primaryDirect);
    }
    // Completion handoff prefers direct delivery first so the completion agent's
    // final visible message wins before falling back to steering.
    const primaryDirect = await params.direct();
    appendPhase("direct-primary", primaryDirect);
    if (primaryDirect.delivered ||
        primaryDirect.disposition === "session_queued" ||
        primaryDirect.disposition === "intentional_non_delivery" ||
        primaryDirect.disposition === "ambiguous" ||
        primaryDirect.disposition === "permanent_failure") {
        return withPhases(primaryDirect);
    }
    if (params.signal?.aborted) {
        return withPhases(primaryDirect);
    }
    const fallbackSteerOutcome = await params.steer();
    const fallbackSteer = mapSteerOutcomeToDeliveryResult(fallbackSteerOutcome);
    appendPhase("steer-fallback", fallbackSteer);
    if (fallbackSteer.delivered) {
        return withPhases(fallbackSteer);
    }
    if (fallbackSteer.terminal) {
        return withPhases(fallbackSteer);
    }
    // Keep the direct failure authoritative; dropped fallback remains in its phase.
    return withPhases(primaryDirect);
}
