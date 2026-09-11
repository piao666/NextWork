import { emitAgentEvent } from "../../infra/agent-events.js";
export function emitModelFallbackStepLifecycle(params) {
    emitAgentEvent({
        runId: params.runId,
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        stream: "lifecycle",
        data: { phase: "fallback_step", ...params.step },
    });
}
