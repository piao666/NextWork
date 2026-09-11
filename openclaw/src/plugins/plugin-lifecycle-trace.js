/** Checks the opt-in plugin lifecycle tracing environment flag. */
export function isPluginLifecycleTraceEnabled() {
    const raw = process.env.OPENCLAW_PLUGIN_LIFECYCLE_TRACE?.trim().toLowerCase();
    return raw === "1" || raw === "true" || raw === "yes";
}
function formatTraceValue(value) {
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return JSON.stringify(value);
}
function emitPluginLifecycleTrace(params) {
    const elapsedMs = Number(process.hrtime.bigint() - params.start) / 1000000;
    const detailText = Object.entries(params.details ?? {})
        .filter((entry) => entry[1] !== undefined)
        .map(([key, value]) => `${key}=${formatTraceValue(value)}`)
        .join(" ");
    const suffix = detailText ? ` ${detailText}` : "";
    console.error(`[plugins:lifecycle] phase=${JSON.stringify(params.phase)} ms=${elapsedMs.toFixed(2)} status=${params.status}${suffix}`);
}
/** Traces a synchronous plugin lifecycle phase when tracing is enabled. */
export function tracePluginLifecyclePhase(phase, fn, details) {
    if (!isPluginLifecycleTraceEnabled()) {
        return fn();
    }
    const start = process.hrtime.bigint();
    let status;
    try {
        const result = fn();
        status = "ok";
        return result;
    }
    catch (error) {
        status = "error";
        throw error;
    }
    finally {
        emitPluginLifecycleTrace({ phase, start, status: status ?? "error", details });
    }
}
/** Traces an async plugin lifecycle phase when tracing is enabled. */
export async function tracePluginLifecyclePhaseAsync(phase, fn, details) {
    if (!isPluginLifecycleTraceEnabled()) {
        return fn();
    }
    const start = process.hrtime.bigint();
    let status;
    try {
        const result = await fn();
        status = "ok";
        return result;
    }
    catch (error) {
        status = "error";
        throw error;
    }
    finally {
        emitPluginLifecycleTrace({ phase, start, status: status ?? "error", details });
    }
}
