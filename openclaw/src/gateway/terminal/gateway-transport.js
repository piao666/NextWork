export const TERMINAL_EVENT_DATA = "terminal.data";
export const TERMINAL_EVENT_EXIT = "terminal.exit";
/** Adapts terminal ownership to targeted gateway delivery and pressure state. */
export function createTerminalSessionTransport(broadcastToConnIds, getBufferedAmount) {
    return {
        emit: (connId, event, payload) => broadcastToConnIds(event, payload, new Set([connId]), {
            // PTY flow control is primary; dropping is the last-resort socket cap guard.
            dropIfSlow: event === TERMINAL_EVENT_DATA,
        }),
        getBufferedAmount,
    };
}
