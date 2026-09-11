/** Wraps a stream function and lets callers mutate outgoing provider payload objects. */
export function streamWithPayloadPatch(underlying, model, context, options, patchPayload) {
    const originalOnPayload = options?.onPayload;
    return underlying(model, context, {
        ...options,
        onPayload: (payload) => {
            // Payload hooks receive mutable provider request objects before the underlying sender uses them.
            if (payload && typeof payload === "object") {
                patchPayload(payload);
            }
            return originalOnPayload?.(payload, model);
        },
    });
}
