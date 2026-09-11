let activationHandler = null;
function registerProviderAuthRuntimeSnapshotActivation(handler) {
    activationHandler = handler;
}
export function registerProviderAuthRuntimeSnapshotActivationOwner(owner) {
    registerProviderAuthRuntimeSnapshotActivation(async (params) => await owner.runExclusive(async () => {
        if (!owner.isCurrent(params.snapshot, params.expectedRevision)) {
            return false;
        }
        try {
            owner.assertValid(params.snapshot);
            if (!params.activateSnapshotIfCurrent()) {
                return false;
            }
            await owner.publish(params.snapshot);
            return true;
        }
        catch (error) {
            return owner.onError(error, params.snapshot);
        }
    }));
}
export function clearProviderAuthRuntimeSnapshotActivation() {
    activationHandler = null;
}
export async function activateProviderAuthRuntimeSnapshot(params) {
    return activationHandler ? await activationHandler(params) : params.activateSnapshotIfCurrent();
}
