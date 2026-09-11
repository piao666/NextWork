import { isDeepStrictEqual } from "node:util";
const MAX_PENDING_TOOL_DELTA_BYTES = 1024 * 1024;
const MAX_PENDING_TOOL_DELTAS = 4096;
const MAX_STREAMED_TOOL_DELTAS = 64 * 1024;
const RETAINED_TOOL_ARGUMENT_CHUNK_BYTES = 16 * 1024;
function contentAt(message, index) {
    return message.content[index];
}
export function createWorkerToolCallStream(params) {
    const pendingDeltas = new Map();
    let pendingDeltaBytes = 0;
    let pendingDeltaCount = 0;
    const started = new Set();
    const ended = new Set();
    const identities = new Map();
    const emittedArgumentChunks = new Map();
    const emittedArgumentChunkBytes = new Map();
    let retainedArgumentBytes = 0;
    let streamedDeltaCount = 0;
    const emitDelta = (contentIndex, delta) => {
        if (!params.isCurrent()) {
            return "cancelled";
        }
        if (streamedDeltaCount + 1 > MAX_STREAMED_TOOL_DELTAS) {
            return "invalid";
        }
        streamedDeltaCount += 1;
        const deltaBytes = Buffer.byteLength(delta, "utf8");
        if (deltaBytes === 0) {
            return params.isCurrent() ? "ok" : "cancelled";
        }
        if (retainedArgumentBytes + deltaBytes > MAX_PENDING_TOOL_DELTA_BYTES) {
            return "invalid";
        }
        params.emit({ type: "toolcall_delta", contentIndex, delta });
        const emitted = emittedArgumentChunks.get(contentIndex) ?? [];
        const emittedBytes = emittedArgumentChunkBytes.get(contentIndex) ?? [];
        const lastIndex = emitted.length - 1;
        const last = emitted[lastIndex];
        const lastBytes = emittedBytes[lastIndex];
        if (last !== undefined &&
            lastBytes !== undefined &&
            lastBytes + deltaBytes <= RETAINED_TOOL_ARGUMENT_CHUNK_BYTES) {
            emitted[lastIndex] = last + delta;
            emittedBytes[lastIndex] = lastBytes + deltaBytes;
        }
        else {
            emitted.push(delta);
            emittedBytes.push(deltaBytes);
        }
        emittedArgumentChunks.set(contentIndex, emitted);
        emittedArgumentChunkBytes.set(contentIndex, emittedBytes);
        retainedArgumentBytes += deltaBytes;
        return params.isCurrent() ? "ok" : "cancelled";
    };
    const start = (contentIndex, partial) => {
        if (started.has(contentIndex)) {
            return params.isCurrent() ? "ok" : "cancelled";
        }
        const content = contentAt(partial, contentIndex);
        if (content?.type !== "toolCall" || !content.id || !content.name) {
            return "invalid";
        }
        if (!params.isCurrent()) {
            return "cancelled";
        }
        started.add(contentIndex);
        identities.set(contentIndex, { id: content.id, name: content.name });
        params.emit({ type: "toolcall_start", contentIndex, id: content.id, toolName: content.name });
        if (!params.isCurrent()) {
            return "cancelled";
        }
        for (const delta of pendingDeltas.get(contentIndex) ?? []) {
            const result = emitDelta(contentIndex, delta);
            pendingDeltaBytes -= Buffer.byteLength(delta, "utf8");
            pendingDeltaCount -= 1;
            if (result !== "ok") {
                return result;
            }
        }
        pendingDeltas.delete(contentIndex);
        return "ok";
    };
    const delta = (contentIndex, value, partial) => {
        if (ended.has(contentIndex)) {
            return "invalid";
        }
        if (started.has(contentIndex)) {
            return emitDelta(contentIndex, value);
        }
        const pending = pendingDeltas.get(contentIndex) ?? [];
        pendingDeltaBytes += Buffer.byteLength(value, "utf8");
        pendingDeltaCount += 1;
        if (pendingDeltaBytes > MAX_PENDING_TOOL_DELTA_BYTES ||
            pendingDeltaCount > MAX_PENDING_TOOL_DELTAS) {
            return "invalid";
        }
        pending.push(value);
        pendingDeltas.set(contentIndex, pending);
        const result = start(contentIndex, partial);
        return result === "invalid" ? "ok" : result;
    };
    const reconcile = (contentIndex, complete) => {
        const identity = identities.get(contentIndex);
        if (!identity || identity.id !== complete.id || identity.name !== complete.name) {
            return "invalid";
        }
        const emittedJson = (emittedArgumentChunks.get(contentIndex) ?? []).join("");
        if (!emittedJson) {
            try {
                const completeJson = JSON.stringify(complete.arguments);
                return typeof completeJson === "string" ? emitDelta(contentIndex, completeJson) : "invalid";
            }
            catch {
                return "invalid";
            }
        }
        try {
            return isDeepStrictEqual(JSON.parse(emittedJson), complete.arguments)
                ? params.isCurrent()
                    ? "ok"
                    : "cancelled"
                : "invalid";
        }
        catch {
            // The protocol has no argument reset event, so incomplete raw JSON fails closed.
            return "invalid";
        }
    };
    const end = (contentIndex, partial, complete) => {
        if (ended.has(contentIndex)) {
            return reconcile(contentIndex, complete);
        }
        const startResult = start(contentIndex, partial);
        if (startResult !== "ok") {
            return startResult;
        }
        const reconcileResult = reconcile(contentIndex, complete);
        if (reconcileResult !== "ok") {
            return reconcileResult;
        }
        ended.add(contentIndex);
        params.emit({ type: "toolcall_end", contentIndex });
        return params.isCurrent() ? "ok" : "cancelled";
    };
    return {
        delta,
        end,
        matchesTerminal: (message) => {
            const terminal = new Set(message.content.flatMap((content, contentIndex) => content.type === "toolCall" ? [contentIndex] : []));
            return (pendingDeltas.size === 0 &&
                terminal.size === started.size &&
                [...started].every((contentIndex) => terminal.has(contentIndex) && ended.has(contentIndex)));
        },
        start,
    };
}
