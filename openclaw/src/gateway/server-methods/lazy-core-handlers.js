export function lazyHandlerModule(loadModule, selectHandlers) {
    let handlersPromise = null;
    // Cache the first import so concurrent calls to one family share its load.
    return () => (handlersPromise ??= loadModule().then(selectHandlers));
}
export function createLazyCoreHandlers(params) {
    return Object.fromEntries(params.methods.map((method) => [
        method,
        async (opts) => {
            const handlers = await params.loadHandlers();
            const handler = handlers[method];
            if (!handler) {
                // Advertised core methods must exist once their family resolves.
                throw new Error(`lazy gateway handler not found: ${method}`);
            }
            await handler(opts);
        },
    ]));
}
