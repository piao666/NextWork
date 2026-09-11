import { WorkerConnectionInterruptedError } from "./worker-connection.js";
import { fenceForOwnershipError } from "./worker-rpc-client-shared.js";
class WorkerInferenceProxyError extends Error {
    response;
    constructor(response) {
        super(response.message);
        this.response = response;
        this.name = "WorkerInferenceProxyError";
    }
    get reason() {
        return this.response.details.reason;
    }
}
function inferenceKey(params) {
    return `${params.sessionId}\u0000${params.runId}\u0000${params.turnId}`;
}
function matchesInferenceIdentity(operation, payload) {
    return (payload.runEpoch === operation.params.runEpoch &&
        payload.sessionId === operation.params.sessionId &&
        payload.runId === operation.params.runId &&
        payload.turnId === operation.params.turnId);
}
export class WorkerInferenceProxyClient {
    connection;
    operations = new Map();
    unsubscribers;
    disposed = false;
    constructor(connection) {
        this.connection = connection;
        this.unsubscribers = [
            connection.onReady(() => this.resume()),
            connection.onTerminalError((error) => this.rejectAllOperations(error)),
            connection.onInferenceEvent((frame) => this.handleEvent(frame.payload)),
            connection.onInferenceTerminal((frame) => this.handleTerminal(frame.payload)),
        ];
    }
    start(params, handlers = {}) {
        if (this.disposed) {
            return Promise.reject(new Error("worker inference client disposed"));
        }
        const snapshot = structuredClone(params);
        const key = inferenceKey(snapshot);
        if (this.operations.has(key)) {
            return Promise.reject(new Error("worker inference turn already active"));
        }
        return new Promise((resolve, reject) => {
            const operation = {
                params: snapshot,
                handlers,
                lastSeq: 0,
                resumeRequested: false,
                startInFlight: false,
                settled: false,
                resolve,
                reject,
            };
            this.operations.set(key, operation);
            this.scheduleStart(operation);
        });
    }
    async cancel(params) {
        const response = await this.connection.requestInferenceCancel(params);
        if (response.ok) {
            return response.payload;
        }
        fenceForOwnershipError(this.connection, response.error);
        throw new WorkerInferenceProxyError(response.error);
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        for (const unsubscribe of this.unsubscribers) {
            unsubscribe();
        }
        for (const operation of this.operations.values()) {
            operation.settled = true;
            operation.reject(new Error("worker inference client disposed"));
        }
        this.operations.clear();
    }
    resume() {
        for (const operation of this.operations.values()) {
            if (operation.startInFlight) {
                operation.resumeRequested = true;
                continue;
            }
            this.scheduleStart(operation);
        }
    }
    scheduleStart(operation) {
        if (operation.startInFlight || operation.settled || this.disposed) {
            return;
        }
        operation.startInFlight = true;
        void this.issueStart(operation);
    }
    async issueStart(operation) {
        let interrupted = false;
        try {
            await this.connection.waitForReady();
            const response = await this.connection.requestInferenceStart(operation.params, (frame) => {
                if (frame.ok && frame.payload.status === "replayed") {
                    operation.lastSeq = 0;
                }
            });
            if (!response.ok) {
                fenceForOwnershipError(this.connection, response.error);
                this.rejectOperation(operation, new WorkerInferenceProxyError(response.error));
                return;
            }
            operation.resumeRequested = false;
        }
        catch (error) {
            if (error instanceof WorkerConnectionInterruptedError) {
                interrupted = true;
            }
            else {
                this.rejectOperation(operation, error instanceof Error ? error : new Error(String(error)));
            }
        }
        finally {
            operation.startInFlight = false;
            if (interrupted && operation.resumeRequested && !operation.settled) {
                operation.resumeRequested = false;
                this.scheduleStart(operation);
            }
        }
    }
    handleEvent(payload) {
        const operation = this.operations.get(inferenceKey(payload));
        if (!operation || operation.settled || !matchesInferenceIdentity(operation, payload)) {
            return;
        }
        this.applyEvent(operation, payload);
    }
    applyEvent(operation, payload) {
        if (payload.seq <= operation.lastSeq) {
            return;
        }
        if (payload.seq !== operation.lastSeq + 1) {
            try {
                operation.handlers.onStreamGap?.({
                    expectedSeq: operation.lastSeq + 1,
                    receivedSeq: payload.seq,
                });
            }
            catch (error) {
                this.rejectOperation(operation, error instanceof Error ? error : new Error(String(error)));
                return;
            }
        }
        operation.lastSeq = payload.seq;
        try {
            operation.handlers.onEvent?.(payload);
        }
        catch (error) {
            this.rejectOperation(operation, error instanceof Error ? error : new Error(String(error)));
        }
    }
    handleTerminal(payload) {
        const operation = this.operations.get(inferenceKey(payload));
        if (!operation || operation.settled || !matchesInferenceIdentity(operation, payload)) {
            return;
        }
        this.applyTerminal(operation, payload);
    }
    applyTerminal(operation, payload) {
        if (payload.seq <= operation.lastSeq) {
            return;
        }
        if (payload.seq !== operation.lastSeq + 1) {
            try {
                operation.handlers.onStreamGap?.({
                    expectedSeq: operation.lastSeq + 1,
                    receivedSeq: payload.seq,
                });
            }
            catch (error) {
                this.rejectOperation(operation, error instanceof Error ? error : new Error(String(error)));
                return;
            }
        }
        operation.lastSeq = payload.seq;
        operation.settled = true;
        this.operations.delete(inferenceKey(operation.params));
        operation.resolve(payload.outcome);
    }
    rejectOperation(operation, error) {
        if (operation.settled) {
            return;
        }
        operation.settled = true;
        this.operations.delete(inferenceKey(operation.params));
        operation.reject(error);
    }
    rejectAllOperations(error) {
        for (const operation of this.operations.values()) {
            this.rejectOperation(operation, error);
        }
    }
}
