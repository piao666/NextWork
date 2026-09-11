const MODEL_LLM_RUNTIME = Symbol("openclaw.modelLlmRuntime");
const streamLlmRuntimes = new WeakMap();
/** Carries the prepared lifecycle runtime without changing the serialized model shape. */
export function bindModelLlmRuntime(model, runtime) {
    const bound = { ...model };
    Object.defineProperty(bound, MODEL_LLM_RUNTIME, {
        value: runtime,
        enumerable: false,
    });
    return bound;
}
export function getModelLlmRuntime(model) {
    return model[MODEL_LLM_RUNTIME];
}
/** Associates a prepared stream entry point with the runtime that owns it. */
export function bindStreamLlmRuntime(streamFn, runtime) {
    streamLlmRuntimes.set(streamFn, runtime);
}
export function getStreamLlmRuntime(streamFn) {
    return streamFn ? streamLlmRuntimes.get(streamFn) : undefined;
}
