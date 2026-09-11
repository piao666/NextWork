import { boundedWorkerError as boundedError } from "./worker-error.js";
export function createWorkerNodeProvisioning(options) {
    const prepare = async (record, provider) => {
        if (record.state !== "requested" ||
            !provider.requiresNodeEnrollment ||
            !options.prepareNodeBootstrap) {
            return;
        }
        // Preparing the immutable runtime must finish before a fresh paid allocation.
        try {
            await options.prepareNodeBootstrap(record);
        }
        catch (error) {
            const current = options.store.get(record.environmentId);
            if (current?.state === "requested" &&
                current.provisionOperationId === record.provisionOperationId) {
                options.move(current, "failed", { lastError: boundedError(error) });
            }
            throw options.serviceError("bootstrap_failure", `Worker node bootstrap preparation failed: ${boundedError(error)}`);
        }
        const current = options.store.get(record.environmentId);
        if (options.isStopping() ||
            !current ||
            current.state !== record.state ||
            current.provisionOperationId !== record.provisionOperationId ||
            current.destroyRequestedAtMs !== null) {
            throw options.serviceError("invalid_state", "Worker provisioning changed during bootstrap preparation");
        }
    };
    const createEnrollmentOperation = (record, provider) => {
        if (provider.requiresNodeEnrollment !== true) {
            return undefined;
        }
        const prepareNodeEnrollment = options.prepareNodeEnrollment;
        if (!prepareNodeEnrollment) {
            throw new Error("Worker node enrollment runtime is unavailable");
        }
        let open = true;
        let enrollment;
        let pending;
        return {
            begin: async () => {
                if (!open || options.isStopping()) {
                    throw new Error("Worker provisioning operation is closed");
                }
                pending ??= prepareNodeEnrollment(record).then((prepared) => {
                    // A provider timeout can close this operation during artifact preparation.
                    if (!open || options.isStopping()) {
                        options.closeNodeEnrollment?.(prepared);
                        throw new Error("Worker provisioning operation is closed");
                    }
                    enrollment = prepared;
                    return prepared;
                });
                return await pending;
            },
            close: () => {
                open = false;
                if (enrollment) {
                    options.closeNodeEnrollment?.(enrollment);
                }
            },
        };
    };
    const finish = async (record, lease, provider, patch) => {
        const nodePatch = {
            ...patch,
            nodeDeviceId: lease.node.deviceId,
            sshEndpoint: null,
        };
        let nodeBuild;
        try {
            if (!options.ensureNodeWorkerBundle) {
                throw new Error("Device worker bundle installer is unavailable");
            }
            nodeBuild = await options.ensureNodeWorkerBundle(lease.node.deviceId);
        }
        catch (error) {
            return await options.failBootstrap(record, lease.leaseId, provider, error, nodePatch);
        }
        return options.commitReady(record, { ...nodeBuild, installKind: "bundle" }, nodePatch);
    };
    return { prepare, createEnrollmentOperation, finish };
}
