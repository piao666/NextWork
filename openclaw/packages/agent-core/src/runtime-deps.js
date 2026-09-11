function missingRuntimeDep(name) {
    return new Error(`engine runtime dependency "${name}" is not configured. Pass an AgentCoreRuntimeDeps instance or a streamFn explicitly.`);
}
/** Resolve the stream function, preferring an explicit override over injected runtime deps. */
export function resolveAgentCoreStreamFn(runtime, streamFn) {
    if (streamFn) {
        return streamFn;
    }
    if (runtime?.streamSimple) {
        return runtime.streamSimple;
    }
    throw missingRuntimeDep("streamSimple");
}
/** Drain a host-decorated stream before reading its final assistant message. */
export async function consumeAgentCoreStream(stream) {
    const response = await stream;
    for await (const _ of response) {
        // drain
    }
    return response.result();
}
/** Resolve the completion function used by non-streaming helper flows. */
export function resolveAgentCoreCompleteFn(runtime) {
    if (runtime?.completeSimple) {
        return runtime.completeSimple;
    }
    throw missingRuntimeDep("completeSimple");
}
