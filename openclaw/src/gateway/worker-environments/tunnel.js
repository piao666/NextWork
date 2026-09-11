import { createWorkerDesktopTunnels } from "./desktop-tunnel.js";
import { prepareWorkerSsh } from "./ssh.js";
import { WorkerTunnelOwnerDisconnectedError, } from "./tunnel-contract.js";
import { createWorkerSshRunner } from "./tunnel-ssh-runner.js";
import { createWorkerWorkspaceActions } from "./workspace-sync.js";
function validateStartRequest(request) {
    if (!request.environmentId.trim()) {
        throw new Error("Worker tunnel environment id must be non-empty");
    }
    if (!Number.isSafeInteger(request.ownerEpoch) || request.ownerEpoch < 0) {
        throw new Error("Worker tunnel owner epoch must be a non-negative safe integer");
    }
}
/** Owns SSH workspace state for remote-exec environments and fences replacement epochs. */
export function createWorkerTunnelManager(options = {}) {
    const runner = options.runner ?? createWorkerSshRunner();
    const desktop = createWorkerDesktopTunnels({
        runner,
        ...(options.desktopSessionRegistry ? { registry: options.desktopSessionRegistry } : {}),
    });
    const entries = new Map();
    const claimedOwnerEpochs = new Map();
    const isCurrent = (entry) => entries.get(entry.environmentId) === entry && !entry.abortController.signal.aborted;
    const createHandle = (entry) => {
        const waitForPrepared = async () => {
            if (isCurrent(entry) && entry.status === "connected" && entry.prepared) {
                return entry.prepared;
            }
            throw new WorkerTunnelOwnerDisconnectedError();
        };
        const workspace = createWorkerWorkspaceActions({
            environmentId: entry.environmentId,
            sharedHost: entry.sharedHost,
            ownerSignal: entry.abortController.signal,
            waitForPrepared,
            runner,
            tasks: entry.workspaceTasks,
            bundleHash: entry.bundleHash,
        });
        return {
            environmentId: entry.environmentId,
            ownerEpoch: entry.ownerEpoch,
            ...workspace,
            stop: () => stop(entry.environmentId, entry.ownerEpoch),
        };
    };
    const stopEntry = (entry) => {
        if (entry.stopPromise) {
            return entry.stopPromise;
        }
        entry.stopPromise = (async () => {
            if (entries.get(entry.environmentId) === entry) {
                entries.delete(entry.environmentId);
            }
            entry.abortController.abort(new Error("Worker tunnel owner stopped"));
            await entry.initialization?.catch(() => undefined);
            await Promise.allSettled(entry.workspaceTasks);
            await entry.prepared?.dispose().catch(() => undefined);
        })();
        return entry.stopPromise;
    };
    async function start(request) {
        validateStartRequest(request);
        const claimedEpoch = claimedOwnerEpochs.get(request.environmentId);
        if (claimedEpoch !== undefined && request.ownerEpoch < claimedEpoch) {
            throw new Error("Worker tunnel owner epoch is stale");
        }
        claimedOwnerEpochs.set(request.environmentId, request.ownerEpoch);
        const current = entries.get(request.environmentId);
        if (current) {
            if (request.ownerEpoch < current.ownerEpoch) {
                throw new Error("Worker tunnel owner epoch is stale");
            }
            if (request.ownerEpoch === current.ownerEpoch) {
                return await current.initialization;
            }
        }
        const entry = {
            environmentId: request.environmentId,
            bundleHash: request.bundleHash,
            ownerEpoch: request.ownerEpoch,
            sharedHost: request.sharedHost === true,
            abortController: new AbortController(),
            status: "connecting",
            workspaceTasks: new Set(),
        };
        // Publish the new owner before waiting for prior teardown so stop/drain can fence initialization.
        entries.set(request.environmentId, entry);
        entry.initialization = (async () => {
            if (current) {
                await stopEntry(current);
            }
            if (!isCurrent(entry)) {
                throw new WorkerTunnelOwnerDisconnectedError();
            }
            const prepared = await prepareWorkerSsh({
                ssh: request.ssh,
                pinnedHostKey: request.ssh.hostKey,
                resolveIdentity: request.resolveIdentity,
                temporaryDirectoryPrefix: "openclaw-worker-workspace-",
            });
            if (!isCurrent(entry)) {
                await prepared.dispose();
                throw new WorkerTunnelOwnerDisconnectedError();
            }
            entry.prepared = prepared;
            entry.status = "connected";
            return createHandle(entry);
        })();
        try {
            return await entry.initialization;
        }
        catch (error) {
            await stopEntry(entry);
            throw error;
        }
    }
    async function stop(environmentId, ownerEpoch) {
        const entry = entries.get(environmentId);
        if (entry && (ownerEpoch === undefined || ownerEpoch === entry.ownerEpoch)) {
            await stopEntry(entry);
        }
        await desktop.stop(environmentId, ownerEpoch);
    }
    async function stopAll() {
        const current = [...entries.values()];
        entries.clear();
        for (const entry of current) {
            entry.abortController.abort(new Error("Worker tunnel manager stopped"));
        }
        await Promise.all([...current.map(stopEntry), desktop.stopAll()]);
    }
    return {
        desktop,
        start,
        stop,
        stopAll,
        status(environmentId) {
            return entries.get(environmentId)?.status ?? "stopped";
        },
    };
}
