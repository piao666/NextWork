/** Canonical stage names for dispatch-time embedded attempt diagnostics. */
export const EMBEDDED_RUN_ATTEMPT_DISPATCH_STAGE = {
    workspace: "attempt-workspace",
    prompt: "attempt-prompt",
    runtimePlan: "attempt-runtime-plan",
    dispatch: "attempt-dispatch",
};
const EMBEDDED_RUN_STAGE_WARN_TOTAL_MS = 10000;
const EMBEDDED_RUN_STAGE_WARN_STAGE_MS = 5000;
/**
 * Creates an append-only stage tracker. `mark` records time since the previous
 * mark while `snapshot` reports current total elapsed time without mutating the
 * recorded stage list.
 */
export function createEmbeddedRunStageTracker(options) {
    const now = options?.now ?? Date.now;
    const startedAt = now();
    let previousAt = startedAt;
    const stages = [];
    const toMs = (value) => Math.max(0, Math.round(value));
    return {
        mark(name) {
            const currentAt = now();
            stages.push({
                name,
                durationMs: toMs(currentAt - previousAt),
                elapsedMs: toMs(currentAt - startedAt),
            });
            previousAt = currentAt;
        },
        snapshot() {
            return {
                totalMs: toMs(now() - startedAt),
                stages: stages.slice(),
            };
        },
    };
}
/** Returns true when either total runtime or any single stage exceeds warning thresholds. */
export function shouldWarnEmbeddedRunStageSummary(summary, options) {
    const totalThresholdMs = options?.totalThresholdMs ?? EMBEDDED_RUN_STAGE_WARN_TOTAL_MS;
    const stageThresholdMs = options?.stageThresholdMs ?? EMBEDDED_RUN_STAGE_WARN_STAGE_MS;
    return (summary.totalMs >= totalThresholdMs ||
        summary.stages.some((stage) => stage.durationMs >= stageThresholdMs));
}
/**
 * Builds the shared "emit stage summary" closure used by run startup and
 * attempt prep: warn when thresholds trip, trace otherwise, stay silent when
 * neither applies.
 */
export function createEmbeddedRunStageSummaryEmitter(options) {
    return (phase) => {
        const summary = options.tracker.snapshot();
        const shouldWarn = shouldWarnEmbeddedRunStageSummary(summary);
        if (!shouldWarn && !options.log.isEnabled("trace")) {
            return;
        }
        const message = formatEmbeddedRunStageSummary(`[trace:embedded-run] ${options.label}: runId=${options.runId} sessionId=${options.sessionId} phase=${phase}`, summary);
        if (shouldWarn) {
            options.log.warn(message);
        }
        else {
            options.log.trace(message);
        }
    };
}
/** Formats stage timing into compact log text for startup/attempt diagnostics. */
export function formatEmbeddedRunStageSummary(prefix, summary) {
    const stages = summary.stages.length > 0
        ? summary.stages
            .map((stage) => `${stage.name}:${stage.durationMs}ms@${stage.elapsedMs}ms`)
            .join(",")
        : "none";
    return `${prefix} totalMs=${summary.totalMs} stages=${stages}`;
}
