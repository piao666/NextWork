import { createDeferredCore } from "../shared/deferred.js";
const runtimeConfigWriteApplications = new WeakMap();
/** Creates a single-owner receipt for one persisted config write. */
export function createRuntimeConfigWriteApplication(runTransaction) {
    let claimed = false;
    const result = createDeferredCore();
    return {
        result: result.promise,
        get claimed() {
            return claimed;
        },
        claim: () => {
            if (claimed) {
                return null;
            }
            claimed = true;
            return { settle: result.resolve, ...(runTransaction ? { runTransaction } : {}) };
        },
    };
}
/** Attaches a private application receipt without changing the config notification contract. */
export function attachRuntimeConfigWriteApplication(target, application) {
    if (application) {
        runtimeConfigWriteApplications.set(target, application);
    }
    return target;
}
/** Copies a private application receipt when rebuilding an internal write carrier. */
export function copyRuntimeConfigWriteApplication(source, target) {
    return attachRuntimeConfigWriteApplication(target, source ? runtimeConfigWriteApplications.get(source) : undefined);
}
/** Returns the private application receipt attached to a write or notification. */
export function getRuntimeConfigWriteApplication(target) {
    return runtimeConfigWriteApplications.get(target);
}
