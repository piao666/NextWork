import { WORKER_TRANSCRIPT_MAX_BATCH_MESSAGES, } from "../../packages/gateway-protocol/src/schema/worker-admission.js";
import { isWorkerTranscriptFrameWithinBudget } from "../../packages/gateway-protocol/src/worker-transcript-budget.js";
import { isWorkerTranscriptMessageFrameSafe } from "./transcript-message.js";
import { WorkerConnectionInterruptedError } from "./worker-connection.js";
import { fenceForOwnershipError, isTerminalConnection } from "./worker-rpc-client-shared.js";
const TRANSCRIPT_SIZE_FRAME_ID = "00000000-0000-4000-8000-000000000000";
class WorkerTranscriptCommitError extends Error {
    response;
    constructor(response, message = response.message) {
        super(message);
        this.response = response;
        this.name = "WorkerTranscriptCommitError";
    }
    get reason() {
        return this.response.details.reason;
    }
}
export class WorkerTranscriptCommitClient {
    connection;
    options;
    baseLeafIdValue;
    nextSeqValue;
    queue = Promise.resolve();
    terminalFailure;
    constructor(connection, options) {
        this.connection = connection;
        this.options = options;
        this.baseLeafIdValue = options.baseLeafId;
        this.nextSeqValue = options.initialSeq ?? 1;
    }
    get baseLeafId() {
        return this.baseLeafIdValue;
    }
    get nextSeq() {
        return this.nextSeqValue;
    }
    commit(messages) {
        const snapshot = structuredClone(messages);
        const operation = this.queue.then(() => this.commitBatches(snapshot));
        this.queue = operation.then(() => undefined, () => undefined);
        return operation;
    }
    async commitBatches(messages) {
        if (messages.length === 0) {
            throw new Error("worker transcript commit requires at least one message");
        }
        const entryIds = [];
        let offset = 0;
        while (offset < messages.length) {
            const batch = this.takeFittingBatch(messages.slice(offset));
            const result = await this.commitBatch(batch);
            entryIds.push(...result.entryIds);
            offset += batch.length;
        }
        const newLeafId = this.baseLeafIdValue;
        if (newLeafId === null) {
            throw new Error("worker transcript commit did not advance the base leaf");
        }
        return { entryIds, newLeafId };
    }
    takeFittingBatch(messages) {
        let batch = [];
        for (const message of messages.slice(0, WORKER_TRANSCRIPT_MAX_BATCH_MESSAGES)) {
            if (!isWorkerTranscriptMessageFrameSafe(message)) {
                throw new Error("worker transcript message exceeds the protocol payload limit");
            }
            const candidate = [...batch, message];
            const frame = {
                type: "req",
                id: TRANSCRIPT_SIZE_FRAME_ID,
                method: "worker.transcript.commit",
                params: {
                    runEpoch: this.options.runEpoch,
                    seq: this.nextSeqValue,
                    baseLeafId: this.baseLeafIdValue,
                    messages: candidate,
                },
            };
            if (!isWorkerTranscriptFrameWithinBudget(frame)) {
                if (batch.length === 0) {
                    throw new Error("worker transcript message exceeds the protocol payload limit");
                }
                break;
            }
            batch = candidate;
        }
        return batch;
    }
    async commitBatch(messages) {
        if (this.terminalFailure) {
            throw this.terminalFailure;
        }
        const request = {
            runEpoch: this.options.runEpoch,
            seq: this.nextSeqValue,
            baseLeafId: this.baseLeafIdValue,
            messages: [...messages],
        };
        while (true) {
            await this.connection.waitForReady();
            try {
                const response = await this.connection.requestTranscriptCommit(request);
                if (response.ok) {
                    this.baseLeafIdValue = response.payload.newLeafId;
                    this.nextSeqValue = request.seq + 1;
                    return response.payload;
                }
                if (response.error.details.reason === "stale-base-leaf") {
                    // A stale base consumes this ledger seq. Retrying against a new leaf
                    // would append output built from stale context; milestone 3 must relaunch.
                    this.nextSeqValue = request.seq + 1;
                    this.terminalFailure = new WorkerTranscriptCommitError(response.error, "Worker transcript base changed; uncommitted messages were not committed; relaunch required.");
                    throw this.terminalFailure;
                }
                fenceForOwnershipError(this.connection, response.error);
                throw new WorkerTranscriptCommitError(response.error);
            }
            catch (error) {
                if (error instanceof WorkerConnectionInterruptedError &&
                    !isTerminalConnection(this.connection)) {
                    continue;
                }
                throw error;
            }
        }
    }
}
