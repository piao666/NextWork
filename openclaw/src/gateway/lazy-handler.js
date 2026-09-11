export function createLazyHandler(method, loadHandlers) {
    return async (opts) => {
        const handler = (await loadHandlers())[method];
        if (!handler) {
            throw new Error(`lazy gateway handler not found: ${method}`);
        }
        await handler(opts);
    };
}
