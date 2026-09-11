import { runWorkerSshCandidates, workerSshCommandOptions } from "./ssh.js";
import { runBoundedInboundRsync as runBoundedInboundRsyncTransfer, workerWorkspaceRsyncRemoteCommand, } from "./workspace-sync-helpers.js";
/** Runs fresh workspace transfers through the lifecycle's advertised SSH candidates. */
export function createWorkerWorkspaceRsyncTransport(options) {
    const runRsync = async (prepared, argv) => await runWorkerSshCandidates(prepared, options.timeoutMs, async (port, remainingTimeoutMs) => await options.runTask(argv(workerWorkspaceRsyncRemoteCommand(prepared, port)), workerSshCommandOptions({
        timeoutMs: remainingTimeoutMs,
        signal: options.ownerSignal,
    })));
    const runBoundedInboundRsync = async (params) => await runWorkerSshCandidates(params.prepared, options.timeoutMs, async (port, remainingTimeoutMs) => await runBoundedInboundRsyncTransfer({
        argv: params.argv(workerWorkspaceRsyncRemoteCommand(params.prepared, port)),
        destinationRoot: params.destinationRoot,
        entryLimit: params.entryLimit,
        totalByteLimit: params.totalByteLimit,
        ownerSignal: options.ownerSignal,
        runTask: options.runTask,
        timeoutMs: remainingTimeoutMs,
    }));
    return { runBoundedInboundRsync, runRsync };
}
