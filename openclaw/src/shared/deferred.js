const promiseWithResolvers = Promise;
export function createDeferredCore() {
    return promiseWithResolvers.withResolvers();
}
