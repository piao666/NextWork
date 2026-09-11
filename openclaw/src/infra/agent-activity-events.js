import { emitAgentEvent } from "./agent-events.js";
/** Emits a typed activity event on the shared agent event bus. */
export function emitAgentActivityEvent(params) {
    emitAgentEvent({
        runId: params.runId,
        stream: params.stream,
        data: params.data,
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
    });
}
