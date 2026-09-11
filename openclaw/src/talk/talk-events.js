/**
 * Canonical event names emitted by Talk sessions across realtime and STT/TTS flows.
 */
export const TALK_EVENT_TYPES = [
    "session.started",
    "session.ready",
    "session.closed",
    "session.error",
    "session.replaced",
    "turn.started",
    "turn.ended",
    "turn.cancelled",
    "capture.started",
    "capture.stopped",
    "capture.cancelled",
    "capture.once",
    "input.audio.delta",
    "input.audio.committed",
    "transcript.delta",
    "transcript.done",
    "output.text.delta",
    "output.text.done",
    "output.audio.started",
    "output.audio.delta",
    "output.audio.done",
    "tool.call",
    "tool.progress",
    "tool.result",
    "tool.error",
    "usage.metrics",
    "latency.metrics",
    "health.changed",
];
// Turn-scoped event names must carry turnId so mixed audio/text/tool streams can be
// reconstructed without guessing from sequence order alone.
const TURN_SCOPED_TALK_EVENT_TYPES = new Set([
    "turn.started",
    "turn.ended",
    "turn.cancelled",
    "input.audio.delta",
    "input.audio.committed",
    "transcript.delta",
    "transcript.done",
    "output.text.delta",
    "output.text.done",
    "output.audio.started",
    "output.audio.delta",
    "output.audio.done",
    "tool.call",
    "tool.progress",
    "tool.result",
    "tool.error",
]);
// Capture-scoped events describe microphone capture lifecycle, which can overlap turns.
const CAPTURE_SCOPED_TALK_EVENT_TYPES = new Set([
    "capture.started",
    "capture.stopped",
    "capture.cancelled",
    "capture.once",
]);
function assertTalkEventCorrelation(input) {
    if (TURN_SCOPED_TALK_EVENT_TYPES.has(input.type) && !input.turnId?.trim()) {
        throw new Error(`Talk event ${input.type} requires turnId`);
    }
    if (CAPTURE_SCOPED_TALK_EVENT_TYPES.has(input.type) && !input.captureId?.trim()) {
        throw new Error(`Talk event ${input.type} requires captureId`);
    }
}
/**
 * Creates a sequencer that stamps Talk events with stable session context and monotonic ids.
 */
export function createTalkEventSequencer(context, options = {}) {
    let seq = 0;
    const now = options.now ?? (() => new Date());
    return {
        next(input) {
            assertTalkEventCorrelation(input);
            seq += 1;
            const timestamp = input.timestamp ??
                (() => {
                    const value = now();
                    return typeof value === "string" ? value : value.toISOString();
                })();
            return {
                ...context,
                id: `${context.sessionId}:${seq}`,
                type: input.type,
                turnId: input.turnId,
                captureId: input.captureId,
                seq,
                timestamp,
                final: input.final,
                callId: input.callId,
                itemId: input.itemId,
                parentId: input.parentId,
                payload: input.payload,
            };
        },
    };
}
