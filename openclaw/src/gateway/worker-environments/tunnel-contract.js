import { NODE_WORKER_CAPACITY_EXHAUSTED_ERROR_CODE } from "../../infra/node-commands.js";
export class WorkerTunnelOwnerDisconnectedError extends Error {
    constructor(message = "Worker tunnel owner is no longer connected") {
        super(message);
        this.name = "WorkerTunnelOwnerDisconnectedError";
    }
}
export class WorkerRunnerUnavailableError extends Error {
    code = "runner-offline";
    constructor() {
        super("The device runner is offline. Reconnect it, retry later, or bring the session back to this gateway.");
        this.name = "WorkerRunnerUnavailableError";
    }
}
export class WorkerRunnerCapacityError extends Error {
    code = NODE_WORKER_CAPACITY_EXHAUSTED_ERROR_CODE;
    constructor() {
        super("device worker capacity remained full");
        this.name = "WorkerRunnerCapacityError";
    }
}
