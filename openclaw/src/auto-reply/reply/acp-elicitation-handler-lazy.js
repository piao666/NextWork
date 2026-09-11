/** Defers the structured-input stack while preserving one exact handler per turn. */
export function createLazyAcpElicitationHandler(params) {
    let handler;
    return async (request, context) => {
        handler ??= import("./acp-elicitation-handler.js").then(({ createAcpElicitationHandler }) => createAcpElicitationHandler(params));
        return (await handler)(request, context);
    };
}
