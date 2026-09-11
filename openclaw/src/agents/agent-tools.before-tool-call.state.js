/**
 * Shared before_tool_call state for adjusted tool params.
 * The adapter and wrapper both consult this map so later execution can use the
 * normalized payload selected by hook processing.
 */
export const adjustedParamsByToolCallId = new Map();
export const preExecutionBlockedToolCallIds = new Set();
export const structuredReplaySafeToolCallIds = new Set();
const startedToolCallIds = new Set();
const trackedToolCallIds = new Set();
const batchAdmittedToolCallIds = new Set();
export function buildAdjustedParamsKey(params) {
    if (params.runId && params.runId.trim()) {
        return `${params.runId}:${params.toolCallId}`;
    }
    return params.toolCallId;
}
/** Consume and remove hook-adjusted params for a completed tool call. */
export function consumeAdjustedParamsForToolCall(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const params = adjustedParamsByToolCallId.get(key);
    adjustedParamsByToolCallId.delete(key);
    return params;
}
/** Snapshot hook-adjusted params without consuming later outcome bookkeeping. */
export function peekAdjustedParamsForToolCall(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const params = adjustedParamsByToolCallId.get(key);
    return params === undefined ? undefined : structuredClone(params);
}
/** Consume whether policy prevented the target tool from starting. */
export function consumePreExecutionBlockedToolCall(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const blocked = preExecutionBlockedToolCallIds.has(key);
    preExecutionBlockedToolCallIds.delete(key);
    return blocked;
}
/** Snapshot whether policy prevented execution without stealing cleanup from the tool owner. */
export function peekPreExecutionBlockedToolCall(toolCallId, runId) {
    return preExecutionBlockedToolCallIds.has(buildAdjustedParamsKey({ runId, toolCallId }));
}
/** Record active wrapper ownership so a racing timeout can inspect the boundary. */
export function recordToolExecutionTracked(toolCallId, runId) {
    trackedToolCallIds.add(buildAdjustedParamsKey({ runId, toolCallId }));
}
export function recordToolExecutionStarted(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    trackedToolCallIds.add(key);
    startedToolCallIds.add(key);
}
/** Release execution-boundary evidence when the wrapped invocation settles. */
export function clearTrackedToolExecution(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    trackedToolCallIds.delete(key);
    startedToolCallIds.delete(key);
}
/**
 * Consume exact in-flight execution state. Undefined means the wrapper already
 * settled or the producer does not participate in OpenClaw boundary tracking.
 */
export function consumeTrackedToolExecutionStarted(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const tracked = trackedToolCallIds.has(key);
    const started = startedToolCallIds.has(key);
    clearTrackedToolExecution(toolCallId, runId);
    return tracked ? started : undefined;
}
export function recordStructuredReplaySafeToolCall(toolCallId, runId) {
    structuredReplaySafeToolCallIds.add(buildAdjustedParamsKey({ runId, toolCallId }));
}
export function consumeStructuredReplaySafeToolCall(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const replaySafe = structuredReplaySafeToolCallIds.has(key);
    structuredReplaySafeToolCallIds.delete(key);
    return replaySafe;
}
/** Mark a call whose loop policy was already admitted with its whole assistant batch. */
export function recordBatchAdmittedToolCall(toolCallId, runId) {
    batchAdmittedToolCallIds.add(buildAdjustedParamsKey({ runId, toolCallId }));
}
/** Consume whole-batch loop admission while leaving the remaining tool policies intact. */
export function consumeBatchAdmittedToolCall(toolCallId, runId) {
    const key = buildAdjustedParamsKey({ runId, toolCallId });
    const admitted = batchAdmittedToolCallIds.has(key);
    batchAdmittedToolCallIds.delete(key);
    return admitted;
}
/** Release exact batch-admission markers for prepared calls suppressed by steering. */
export function releaseBatchAdmittedToolCalls(toolCallIds, runId) {
    for (const toolCallId of toolCallIds) {
        batchAdmittedToolCallIds.delete(buildAdjustedParamsKey({ runId, toolCallId }));
    }
}
/** Remove unused batch-admission markers when their embedded run ends. */
export function clearBatchAdmittedToolCallsForRun(runId) {
    const prefix = `${runId}:`;
    for (const key of batchAdmittedToolCallIds) {
        if (key.startsWith(prefix)) {
            batchAdmittedToolCallIds.delete(key);
        }
    }
}
/** Clear adjusted tool parameters between isolated tests. */
export function resetAdjustedParamsByToolCallIdForTests() {
    adjustedParamsByToolCallId.clear();
    preExecutionBlockedToolCallIds.clear();
    trackedToolCallIds.clear();
    startedToolCallIds.clear();
    structuredReplaySafeToolCallIds.clear();
    batchAdmittedToolCallIds.clear();
}
