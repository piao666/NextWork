/** Serializes local workspace mutation and forced teardown per environment. */
export function createWorkerWorkspaceOperationCoordinator() {
    const tails = new Map();
    return {
        async run(environmentId, operation) {
            const previous = tails.get(environmentId) ?? Promise.resolve();
            const result = previous.catch(() => undefined).then(operation);
            const tail = result.then(() => undefined, () => undefined);
            tails.set(environmentId, tail);
            void tail.finally(() => {
                if (tails.get(environmentId) === tail) {
                    tails.delete(environmentId);
                }
            });
            return await result;
        },
    };
}
