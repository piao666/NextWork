/**
 * Tiny event bus abstraction for session UI/runtime notifications.
 *
 * Isolates handler failures so one bad subscriber cannot break later listeners.
 */
import { EventEmitter } from "node:events";
/** Creates an in-process event bus with unsubscribe and clear support. */
export function createEventBus() {
    const emitter = new EventEmitter();
    return {
        emit: (channel, data) => {
            emitter.emit(channel, data);
        },
        on: (channel, handler) => {
            const safeHandler = (data) => {
                try {
                    handler(data);
                }
                catch (err) {
                    // Session event handlers are observers; log and keep the bus alive.
                    console.error(`Event handler error (${channel}):`, err);
                }
            };
            emitter.on(channel, safeHandler);
            return () => emitter.off(channel, safeHandler);
        },
        clear: () => {
            emitter.removeAllListeners();
        },
    };
}
