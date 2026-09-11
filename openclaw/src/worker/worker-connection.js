import { DEFAULT_PREAUTH_HANDSHAKE_TIMEOUT_MS } from "../../packages/gateway-client/src/timeouts.js";
import { computeBackoff, sleepWithAbort } from "../infra/backoff.js";
import { notifyListeners } from "../shared/listeners.js";
import { connectWorkerConnectionAttempt, isRetryableWorkerCloseReason, } from "./worker-connection-admission.js";
import { WORKER_ADMISSION_DEADLINE_MS, WorkerAdmissionDeadlineExceededError, WorkerAdmissionError, WorkerConnectionInterruptedError, WorkerConnectionStoppedError, WorkerFencedError, formatWorkerConnectionFailure, isFencedCloseReason, resolvePositiveTimeout, toWorkerConnectionError, } from "./worker-connection-contract.js";
import { WorkerConnectionEndpointError } from "./worker-connection-endpoint.js";
import { WorkerConnectionFrameDispatcher } from "./worker-connection-frames.js";
export { WorkerConnectionInterruptedError } from "./worker-connection-contract.js";
const DEFAULT_RECONNECT_BACKOFF = {
    initialMs: 250,
    maxMs: 30000,
    factor: 2,
    jitter: 0.1,
};
const DEFAULT_ADMISSION_TIMEOUT_MS = DEFAULT_PREAUTH_HANDSHAKE_TIMEOUT_MS;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const WORKER_SESSION_SPAWN_TIMEOUT_MS = 15 * 60000;
const WORKER_SESSION_SEND_TIMEOUT_SLACK_MS = 60000;
export class WorkerConnection {
    options;
    stateValue = { kind: "idle" };
    readyWaiters = new Set();
    readyListeners = new Set();
    stateListeners = new Set();
    frames;
    reconnectAbort = new AbortController();
    exitPromise;
    resolveExit;
    exitSettled = false;
    generation = 0;
    socket;
    startPromise;
    reconnectPromise;
    heartbeatTimer;
    admissionTimeoutMs;
    admissionDeadlineMs;
    requestTimeoutMs;
    constructor(options) {
        this.options = options;
        this.admissionTimeoutMs = resolvePositiveTimeout(options.admissionTimeoutMs, DEFAULT_ADMISSION_TIMEOUT_MS);
        this.admissionDeadlineMs = resolvePositiveTimeout(options.admissionDeadlineMs, WORKER_ADMISSION_DEADLINE_MS);
        this.requestTimeoutMs = resolvePositiveTimeout(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
        this.exitPromise = new Promise((resolve) => {
            this.resolveExit = resolve;
        });
        this.frames = new WorkerConnectionFrameDispatcher({
            connectParams: () => this.options.connectParams,
            requestTimeoutMs: this.requestTimeoutMs,
            isReady: () => this.stateValue.kind === "ready",
            socket: () => this.socket,
            isTerminal: () => this.isTerminal(),
            terminalError: () => this.terminalError(),
            interruptReadySocket: (socket) => this.interruptReadySocket(socket),
        });
    }
    get state() {
        return this.stateValue;
    }
    start() {
        if (this.stateValue.kind === "ready") {
            return Promise.resolve(this.stateValue.hello);
        }
        if (this.startPromise) {
            return this.startPromise;
        }
        if (this.isTerminal()) {
            return Promise.reject(this.terminalError());
        }
        this.startPromise = this.connectUntilReady();
        return this.startPromise;
    }
    waitForExit() {
        return this.exitPromise;
    }
    waitForReady() {
        if (this.stateValue.kind === "ready") {
            return Promise.resolve(this.stateValue.hello);
        }
        if (this.isTerminal()) {
            return Promise.reject(this.terminalError());
        }
        return new Promise((resolve, reject) => {
            this.readyWaiters.add({ resolve, reject });
        });
    }
    onReady(listener) {
        this.readyListeners.add(listener);
        return () => this.readyListeners.delete(listener);
    }
    onStateChange(listener) {
        this.stateListeners.add(listener);
        return () => this.stateListeners.delete(listener);
    }
    onTerminalError(listener) {
        return this.onStateChange((state) => {
            if (this.isTerminal(state)) {
                listener(this.terminalError(state));
            }
        });
    }
    onInferenceEvent(listener) {
        return this.frames.onInferenceEvent(listener);
    }
    onInferenceTerminal(listener) {
        return this.frames.onInferenceTerminal(listener);
    }
    async stop() {
        if (this.stateValue.kind === "stopped") {
            return;
        }
        this.reconnectAbort.abort(new Error("worker connection stopped"));
        this.stopHeartbeat();
        const stopped = new WorkerConnectionStoppedError();
        this.frames.rejectPending(stopped);
        this.rejectReadyWaiters(stopped);
        this.socket?.close(1000, "worker stopped");
        this.socket = undefined;
        this.transition({ kind: "stopped" });
        this.settleExit({ kind: "stopped" });
    }
    fence(reason) {
        if (!this.isTerminal()) {
            this.finishFenced(reason);
        }
    }
    requestHeartbeat(params) {
        return this.frames.request("heartbeat", params);
    }
    requestTranscriptCommit(params) {
        return this.frames.request("transcript", params);
    }
    requestLiveEvent(params) {
        return this.frames.request("live-event", params);
    }
    requestSessionsSpawn(params) {
        const timeoutMs = Math.max(this.requestTimeoutMs, WORKER_SESSION_SPAWN_TIMEOUT_MS);
        return this.requestDurableSessionOperation(() => this.frames.request("sessions-spawn", params, undefined, timeoutMs));
    }
    requestSessionsSend(params) {
        const requestedTimeoutMs = (params.timeoutSeconds ?? 30) * 1000 + WORKER_SESSION_SEND_TIMEOUT_SLACK_MS;
        const timeoutMs = Math.max(this.requestTimeoutMs, requestedTimeoutMs);
        return this.requestDurableSessionOperation(() => this.frames.request("sessions-send", params, undefined, timeoutMs));
    }
    requestGitHubPublish(params) {
        return this.requestDurableSessionOperation(() => this.frames.request("github-publish", params));
    }
    requestPortal(params) {
        return this.frames.request("portal", params);
    }
    requestComputer(params) {
        // Desktop input is not a durable session operation. A lost response cannot
        // automatically replay clicks or typing on a reconnected transport.
        return this.frames.request("computer", params, undefined, params.timeoutMs);
    }
    async requestDurableSessionOperation(request) {
        for (;;) {
            try {
                return await request();
            }
            catch (error) {
                if (!(error instanceof WorkerConnectionInterruptedError) || this.isTerminal()) {
                    throw error;
                }
                // The Gateway durably coordinates these calls by toolCallId. Reconnect
                // and replay the identical request until a response arrives or the
                // credential/connection is terminal; transient reconnects cannot invent
                // a second operation.
                await this.waitForReady();
            }
        }
    }
    requestInferenceStart(params, beforeResolve) {
        return this.frames.request("inference-start", params, beforeResolve);
    }
    requestInferenceCancel(params) {
        return this.frames.request("inference-cancel", params);
    }
    async connectUntilReady() {
        const startedAt = Date.now();
        let attempt = 0;
        let lastFailure;
        while (!this.isTerminal()) {
            let remainingMs = this.admissionDeadlineMs - (Date.now() - startedAt);
            if (remainingMs <= 0) {
                throw this.failAdmissionDeadline(attempt, lastFailure);
            }
            if (attempt > 0) {
                this.transition({ kind: "reconnecting", attempt });
                try {
                    await sleepWithAbort(Math.min(computeBackoff(this.options.reconnectBackoff ?? DEFAULT_RECONNECT_BACKOFF, attempt), remainingMs), this.reconnectAbort.signal);
                }
                catch (error) {
                    throw this.isTerminal() ? this.terminalError() : toWorkerConnectionError(error);
                }
                remainingMs = this.admissionDeadlineMs - (Date.now() - startedAt);
                if (remainingMs <= 0) {
                    throw this.failAdmissionDeadline(attempt, lastFailure);
                }
            }
            try {
                const hello = await this.connectOnce(attempt, Math.min(this.admissionTimeoutMs, remainingMs));
                this.reportConnectionFailure(undefined);
                return hello;
            }
            catch (error) {
                if (this.isTerminal()) {
                    throw this.terminalError();
                }
                lastFailure = toWorkerConnectionError(error);
                this.reportConnectionFailure(new Error(formatWorkerConnectionFailure(this.options, lastFailure)));
                if (error instanceof WorkerAdmissionError) {
                    if (error.retryable) {
                        attempt += 1;
                        continue;
                    }
                    this.handleAdmissionFailure(error);
                    throw error;
                }
                if (error instanceof WorkerConnectionEndpointError) {
                    this.finishFailed(error);
                    throw error;
                }
                attempt += 1;
            }
        }
        throw this.terminalError();
    }
    connectOnce(attempt, attemptTimeoutMs) {
        const generation = ++this.generation;
        this.transition({ kind: "connecting", attempt });
        return connectWorkerConnectionAttempt({
            attemptTimeoutMs,
            connectionOptions: this.options,
            isCurrentGeneration: () => generation === this.generation,
            isTerminal: () => this.isTerminal(),
            onSocket: (socket) => {
                this.socket = socket;
            },
            onAdmitting: () => {
                this.transition({ kind: "admitting", attempt });
            },
            onReady: (hello) => {
                this.transition({ kind: "ready", hello });
                this.notifyReady(hello);
                this.startHeartbeat(hello.policy.heartbeatIntervalMs);
            },
            onReadyFrame: (frame, socket) => {
                this.frames.dispatchReadyFrame(frame, socket);
            },
            onSocketClosed: () => {
                this.stopHeartbeat();
                this.socket = undefined;
                const interrupted = new WorkerConnectionInterruptedError();
                this.frames.rejectPending(interrupted);
            },
            onReadyClose: (reason) => this.handleReadyClose(reason),
        });
    }
    handleReadyClose(reason) {
        if (this.isTerminal()) {
            return;
        }
        if (reason && isFencedCloseReason(reason)) {
            this.finishFenced(reason);
            return;
        }
        if (reason && !isRetryableWorkerCloseReason(reason)) {
            this.finishFailed(new WorkerAdmissionError(reason, false));
            return;
        }
        if (!this.reconnectPromise) {
            this.reconnectPromise = this.reconnectAfterClose();
        }
    }
    async reconnectAfterClose() {
        try {
            await this.connectUntilReady();
        }
        catch (error) {
            if (!this.isTerminal()) {
                this.finishFailed(toWorkerConnectionError(error));
            }
        }
        finally {
            this.reconnectPromise = undefined;
        }
    }
    handleAdmissionFailure(error) {
        if (isFencedCloseReason(error.reason)) {
            this.finishFenced(error.reason);
            return;
        }
        this.finishFailed(error);
    }
    startHeartbeat(intervalMs) {
        this.stopHeartbeat();
        this.heartbeatTimer = setTimeout(() => {
            this.heartbeatTimer = undefined;
            void this.sendHeartbeat();
        }, intervalMs);
        this.heartbeatTimer.unref?.();
    }
    async sendHeartbeat() {
        if (this.stateValue.kind !== "ready") {
            return;
        }
        const intervalMs = this.stateValue.hello.policy.heartbeatIntervalMs;
        try {
            const response = await this.requestHeartbeat({
                sentAtMs: Date.now(),
                status: this.options.heartbeatStatus?.() ?? "ready",
            });
            if (response.ok) {
                if (response.payload.ownerEpoch !== this.options.connectParams.admission.ownerEpoch) {
                    // Fenced: state is now terminal, so the trailing kind==="ready" guard skips re-arming.
                    this.finishFenced("owner-epoch-mismatch");
                }
            }
            else if (isFencedCloseReason(response.error.details.reason)) {
                this.finishFenced(response.error.details.reason);
                return;
            }
            else {
                this.finishFailed(new Error(`worker heartbeat rejected: ${response.error.details.reason}`));
                return;
            }
        }
        catch (error) {
            if (!(error instanceof WorkerConnectionInterruptedError) && !this.isTerminal()) {
                this.finishFailed(toWorkerConnectionError(error));
                return;
            }
        }
        if (this.stateValue.kind === "ready") {
            this.startHeartbeat(intervalMs);
        }
    }
    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearTimeout(this.heartbeatTimer);
            this.heartbeatTimer = undefined;
        }
    }
    interruptReadySocket(socket) {
        if (this.socket === socket && this.stateValue.kind === "ready") {
            this.transition({ kind: "reconnecting", attempt: 0 });
        }
        socket.terminate();
    }
    notifyReady(hello) {
        const waiters = [...this.readyWaiters];
        this.readyWaiters.clear();
        for (const waiter of waiters) {
            waiter.resolve(hello);
        }
        notifyListeners(this.readyListeners, hello);
    }
    transition(state) {
        this.stateValue = state;
        notifyListeners(this.stateListeners, state);
    }
    reportConnectionFailure(error) {
        try {
            this.options.onConnectionFailure?.(error);
        }
        catch {
            // Diagnostics must never change connection retry or admission behavior.
        }
    }
    finishFenced(reason) {
        this.stopHeartbeat();
        const error = new WorkerFencedError(reason);
        this.frames.rejectPending(error);
        this.rejectReadyWaiters(error);
        this.socket?.close(1008, reason);
        this.transition({ kind: "fenced", reason });
        this.settleExit({ kind: "fenced", reason });
    }
    finishFailed(error) {
        this.stopHeartbeat();
        this.frames.rejectPending(error);
        this.rejectReadyWaiters(error);
        this.socket?.close(1008, "invalid-frame");
        this.transition({ kind: "failed", error });
        this.settleExit({ kind: "failed", error });
    }
    rejectReadyWaiters(error) {
        const waiters = [...this.readyWaiters];
        this.readyWaiters.clear();
        for (const waiter of waiters) {
            waiter.reject(error);
        }
    }
    settleExit(exit) {
        if (this.exitSettled) {
            return;
        }
        this.exitSettled = true;
        this.resolveExit(exit);
    }
    failAdmissionDeadline(attempts, lastFailure) {
        if (this.isTerminal()) {
            return this.terminalError();
        }
        const error = new WorkerAdmissionDeadlineExceededError(formatWorkerConnectionFailure(this.options, lastFailure ?? "no connection attempt completed", attempts));
        this.reportConnectionFailure(error);
        this.finishFailed(error);
        return error;
    }
    isTerminal(state = this.stateValue) {
        return state.kind === "failed" || state.kind === "fenced" || state.kind === "stopped";
    }
    terminalError(state = this.stateValue) {
        if (state.kind === "failed") {
            return state.error;
        }
        if (state.kind === "fenced") {
            return new WorkerFencedError(state.reason);
        }
        if (state.kind === "stopped") {
            return new WorkerConnectionStoppedError();
        }
        return new WorkerConnectionInterruptedError("worker connection terminated");
    }
}
export function createWorkerConnection(options) {
    return new WorkerConnection(options);
}
