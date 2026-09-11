// Bind to the actual invocation context after watchdog projection. Public
// metadata cannot supply billing or committed-context facts for the owning run.
const recorderByRuntimeContext = new WeakMap();
export function attachCompactionAccountingRecorder(runtimeContext, recorder) {
    recorderByRuntimeContext.set(runtimeContext, recorder);
}
export function readCompactionAccountingRecorder(runtimeContext) {
    return runtimeContext ? recorderByRuntimeContext.get(runtimeContext) : undefined;
}
