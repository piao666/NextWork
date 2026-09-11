import { randomUUID } from "node:crypto";
import { Value } from "typebox/value";
import { WebSocket } from "ws";
import { WorkerGitHubPublishResponseFrameSchema, WorkerHeartbeatResponseFrameSchema, WorkerLiveEventResponseFrameSchema, WorkerPortalResponseFrameSchema, WORKER_PROTOCOL_MAX_PAYLOAD_BYTES, WorkerSessionsSendResponseFrameSchema, WorkerSessionsSpawnResponseFrameSchema, WorkerTranscriptCommitResponseFrameSchema, } from "../../packages/gateway-protocol/src/schema/worker-admission.js";
import { WorkerComputerResponseFrameSchema, } from "../../packages/gateway-protocol/src/schema/worker-computer.js";
import { WorkerInferenceCancelResponseFrameSchema, WorkerInferenceStartResponseFrameSchema, WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES, validateWorkerInferenceEventFrame, validateWorkerInferenceTerminalFrame, } from "../../packages/gateway-protocol/src/schema/worker-inference.js";
import { isWorkerTranscriptFrameWithinBudget } from "../../packages/gateway-protocol/src/worker-transcript-budget.js";
import { notifyListeners } from "../shared/listeners.js";
import { createPendingRequestRegistry, } from "../shared/pending-request-registry.js";
import { WorkerConnectionInterruptedError, toWorkerConnectionError, } from "./worker-connection-contract.js";
const WORKER_REQUEST_SPECS = {
    heartbeat: {
        method: "worker.heartbeat",
        responseSchema: WorkerHeartbeatResponseFrameSchema,
    },
    transcript: {
        method: "worker.transcript.commit",
        responseSchema: WorkerTranscriptCommitResponseFrameSchema,
    },
    "live-event": {
        method: "worker.live-event",
        responseSchema: WorkerLiveEventResponseFrameSchema,
    },
    "sessions-spawn": {
        method: "worker.sessions.spawn",
        responseSchema: WorkerSessionsSpawnResponseFrameSchema,
    },
    "sessions-send": {
        method: "worker.sessions.send",
        responseSchema: WorkerSessionsSendResponseFrameSchema,
    },
    "github-publish": {
        method: "worker.github.publish",
        responseSchema: WorkerGitHubPublishResponseFrameSchema,
    },
    portal: {
        method: "worker.portal",
        responseSchema: WorkerPortalResponseFrameSchema,
    },
    computer: {
        method: "worker.computer",
        responseSchema: WorkerComputerResponseFrameSchema,
    },
    "inference-start": {
        method: "worker.inference.start",
        responseSchema: WorkerInferenceStartResponseFrameSchema,
    },
    "inference-cancel": {
        method: "worker.inference.cancel",
        responseSchema: WorkerInferenceCancelResponseFrameSchema,
    },
};
function responseId(frame) {
    if (!frame || typeof frame !== "object") {
        return undefined;
    }
    const candidate = frame;
    return candidate.type === "res" && typeof candidate.id === "string" ? candidate.id : undefined;
}
export function closeInvalidWorkerFrame(socket) {
    if (socket.readyState === WebSocket.OPEN) {
        socket.close(1008, "invalid-frame");
    }
}
export class WorkerConnectionFrameDispatcher {
    options;
    pending = createPendingRequestRegistry();
    inferenceEventListeners = new Set();
    inferenceTerminalListeners = new Set();
    constructor(options) {
        this.options = options;
    }
    onInferenceEvent(listener) {
        this.inferenceEventListeners.add(listener);
        return () => this.inferenceEventListeners.delete(listener);
    }
    onInferenceTerminal(listener) {
        this.inferenceTerminalListeners.add(listener);
        return () => this.inferenceTerminalListeners.delete(listener);
    }
    dispatchReadyFrame(frame, socket) {
        if (validateWorkerInferenceEventFrame(frame)) {
            if (!this.matchesInferenceIdentity(frame.payload)) {
                closeInvalidWorkerFrame(socket);
                return;
            }
            notifyListeners(this.inferenceEventListeners, frame);
            return;
        }
        if (validateWorkerInferenceTerminalFrame(frame)) {
            if (!this.matchesInferenceIdentity(frame.payload)) {
                closeInvalidWorkerFrame(socket);
                return;
            }
            notifyListeners(this.inferenceTerminalListeners, frame);
            return;
        }
        const id = responseId(frame);
        const pending = id ? this.pending.get(id) : undefined;
        if (!id || !pending) {
            closeInvalidWorkerFrame(socket);
            return;
        }
        if (!this.resolvePendingFrame(id, pending, frame)) {
            closeInvalidWorkerFrame(socket);
        }
    }
    rejectPending(error) {
        this.pending.rejectAll(error);
    }
    matchesInferenceIdentity(payload) {
        const admission = this.options.connectParams().admission;
        return payload.runEpoch === admission.ownerEpoch && payload.sessionId === admission.sessionId;
    }
    request(kind, params, beforeResolve, timeoutMs) {
        const id = randomUUID();
        const spec = WORKER_REQUEST_SPECS[kind];
        const frame = { type: "req", id, method: spec.method, params };
        if (kind === "transcript" &&
            !isWorkerTranscriptFrameWithinBudget({
                type: "req",
                id,
                method: "worker.transcript.commit",
                // SAFETY: The generic request kind selects its matching WorkerRequestParams member.
                params: params,
            })) {
            return Promise.reject(new Error("worker transcript exceeds the protocol payload limit"));
        }
        const wrappedBeforeResolve = beforeResolve
            ? (response) => beforeResolve(response)
            : undefined;
        return this.sendRequest(id, frame, {
            kind,
            ...(wrappedBeforeResolve ? { beforeResolve: wrappedBeforeResolve } : {}),
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
    }
    resolvePendingFrame(id, pending, frame) {
        const spec = WORKER_REQUEST_SPECS[pending.value.kind];
        if (!Value.Check(spec.responseSchema, frame)) {
            return false;
        }
        const completed = this.pending.take(id, pending);
        if (!completed) {
            return false;
        }
        const response = frame;
        try {
            completed.value.beforeResolve?.(response);
        }
        catch (error) {
            completed.reject(toWorkerConnectionError(error));
            return true;
        }
        completed.resolve(response);
        return true;
    }
    sendRequest(id, frame, value) {
        const ready = this.options.isReady();
        const readySocket = ready ? this.options.socket() : undefined;
        if (!ready || !readySocket || readySocket.readyState !== WebSocket.OPEN) {
            return Promise.reject(this.options.isTerminal()
                ? this.options.terminalError()
                : new WorkerConnectionInterruptedError("worker connection is not ready"));
        }
        let encoded;
        try {
            encoded = JSON.stringify(frame);
        }
        catch (error) {
            return Promise.reject(toWorkerConnectionError(error));
        }
        const payloadLimit = value.kind === "inference-start" || value.kind === "transcript"
            ? WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES
            : WORKER_PROTOCOL_MAX_PAYLOAD_BYTES;
        if (Buffer.byteLength(encoded, "utf8") > payloadLimit) {
            return Promise.reject(new Error("worker request exceeds the protocol payload limit"));
        }
        const pending = this.pending.add(id, {
            value,
            timeoutMs: value.timeoutMs ?? this.options.requestTimeoutMs,
            timeoutError: () => new WorkerConnectionInterruptedError(`worker ${value.kind} response timed out`),
            onTimeout: () => this.options.interruptReadySocket(readySocket),
        });
        if (!pending) {
            return Promise.reject(new Error("worker request id collision"));
        }
        try {
            readySocket.send(encoded, (error) => {
                if (!error) {
                    return;
                }
                const failed = this.pending.take(id, pending);
                if (!failed) {
                    return;
                }
                failed.reject(new WorkerConnectionInterruptedError(error.message));
                this.options.interruptReadySocket(readySocket);
            });
        }
        catch (error) {
            this.pending
                .take(id, pending)
                ?.reject(new WorkerConnectionInterruptedError(toWorkerConnectionError(error).message));
            this.options.interruptReadySocket(readySocket);
        }
        return pending.promise;
    }
}
