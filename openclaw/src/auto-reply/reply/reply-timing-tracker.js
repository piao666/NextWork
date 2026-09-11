import { isDiagnosticFlagEnabled } from "../../infra/diagnostic-flags.js";
const disabledTimingTracker = {
    async measure(_name, run) {
        return await run();
    },
    measureSync(_name, run) {
        return run();
    },
    logIfSlow() { },
};
/** Checks config/env diagnostic flags for reply profiling. */
export function isReplyProfilerEnabled(params) {
    const cfg = params?.config;
    const env = params?.env ?? process.env;
    return (isDiagnosticFlagEnabled("profiler", cfg, env) ||
        isDiagnosticFlagEnabled("reply.profiler", cfg, env));
}
/** Creates a no-timer pass-through unless reply profiling is enabled. */
export function createReplyTimingTracker(params) {
    const enabled = params.enabled ?? isReplyProfilerEnabled({ config: params.config, env: params.env });
    if (!enabled) {
        // Normal turns share this pass-through, avoiding Date.now and span arrays.
        return disabledTimingTracker;
    }
    const startedAt = Date.now();
    const spans = [];
    let didLog = false;
    const totalWarnMs = params.totalWarnMs ?? 1000;
    const stageWarnMs = params.stageWarnMs ?? 500;
    const toMs = (value) => Math.max(0, Math.round(value));
    const record = (name, spanStartedAt) => {
        spans.push({
            name,
            durationMs: toMs(Date.now() - spanStartedAt),
            elapsedMs: toMs(Date.now() - startedAt),
        });
    };
    return {
        async measure(name, run) {
            const spanStartedAt = Date.now();
            try {
                return await run();
            }
            finally {
                record(name, spanStartedAt);
            }
        },
        measureSync(name, run) {
            const spanStartedAt = Date.now();
            try {
                return run();
            }
            finally {
                record(name, spanStartedAt);
            }
        },
        logIfSlow(logParams, options) {
            if (didLog && !options?.repeat) {
                return;
            }
            const summary = { totalMs: toMs(Date.now() - startedAt), spans: spans.slice() };
            if (summary.totalMs < totalWarnMs &&
                !summary.spans.some((span) => span.durationMs >= stageWarnMs)) {
                return;
            }
            if (!options?.repeat) {
                didLog = true;
            }
            const formattedSpans = summary.spans.length > 0
                ? summary.spans
                    .map((span) => `${span.name}:${span.durationMs}ms@${span.elapsedMs}ms`)
                    .join(",")
                : "none";
            if (params.formatMessage) {
                const detailParams = logParams;
                const details = Object.fromEntries((params.detailKeys?.(logParams) ?? []).map((key) => [key, detailParams[key]]));
                params.log.warn(params.formatMessage(logParams, summary, formattedSpans), {
                    ...details,
                    totalMs: summary.totalMs,
                    spans: summary.spans,
                });
                return;
            }
            const defaults = logParams;
            const suffix = [
                `totalMs=${summary.totalMs}`,
                `stages=${formattedSpans}`,
                defaults.outcome ? `outcome=${defaults.outcome}` : undefined,
                defaults.reason ? `reason=${defaults.reason}` : undefined,
                defaults.error ? `error="${defaults.error}"` : undefined,
            ]
                .filter(Boolean)
                .join(" ");
            params.log.warn(`${defaults.message} ${suffix}`, {
                ...defaults.details,
                outcome: defaults.outcome,
                reason: defaults.reason,
                error: defaults.error,
                totalMs: summary.totalMs,
                spans: summary.spans,
            });
        },
    };
}
