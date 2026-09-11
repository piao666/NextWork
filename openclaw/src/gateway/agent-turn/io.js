export function createAgentTurnIo(respond) {
    const emit = (frame, meta) => {
        // Response order is positional, and final responses may outlive the handler.
        // Delegate synchronously while preserving the original three- or four-argument call.
        if (meta === undefined) {
            respond(...frame);
            return;
        }
        respond(...frame, meta);
    };
    return { emitAcceptance: emit, emitFinal: emit };
}
