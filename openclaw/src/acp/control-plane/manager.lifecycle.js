const ACP_SESSION_MANAGER_DISPOSERS = new WeakMap();
export function registerAcpSessionManagerDisposer(manager, dispose) {
    ACP_SESSION_MANAGER_DISPOSERS.set(manager, dispose);
}
/** Stops active turns and closes process-local handles without widening the public manager API. */
export async function disposeAcpSessionManagerInstance(manager, reason) {
    const dispose = ACP_SESSION_MANAGER_DISPOSERS.get(manager);
    if (!dispose) {
        throw new Error("ACP session manager disposer unavailable");
    }
    await dispose(reason);
}
