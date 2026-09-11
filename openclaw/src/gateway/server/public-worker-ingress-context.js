const publicWorkerIngressContexts = new WeakMap();
/** Carry route-authenticated public ingress facts into the shared connection owner. */
export function markPublicWorkerIngress(socket, context) {
    publicWorkerIngressContexts.set(socket, context);
}
export function takePublicWorkerIngress(socket) {
    const context = publicWorkerIngressContexts.get(socket);
    publicWorkerIngressContexts.delete(socket);
    return context;
}
