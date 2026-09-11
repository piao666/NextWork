import { createDeferredCore } from "../shared/deferred.js";
/** One Gateway owner fences every plugin publication across startup and hot replacement. */
export function createGatewayPluginRuntimeGeneration(params) {
    let current;
    let pending;
    const createClaim = () => {
        const claim = Object.freeze({
            isCurrent: () => current === claim && pending === undefined,
            waitForUnblocked: async () => {
                for (;;) {
                    const reservation = pending;
                    if (current !== claim || !reservation) {
                        return claim.isCurrent();
                    }
                    await reservation.settled.promise;
                }
            },
            publish: (publication) => {
                if (!claim.isCurrent()) {
                    return false;
                }
                publication();
                return true;
            },
        });
        return claim;
    };
    current = createClaim();
    return {
        currentClaim: () => current,
        currentServices: () => params.getServices(),
        publishServices: (claim, services) => claim.publish(() => params.setServices(services)),
        reserve: () => {
            if (pending) {
                throw new Error("a Gateway plugin runtime replacement is already pending");
            }
            const reservation = { claim: createClaim(), settled: createDeferredCore() };
            pending = reservation;
            const settle = (accepted) => {
                if (pending !== reservation) {
                    return;
                }
                if (accepted) {
                    current = reservation.claim;
                }
                pending = undefined;
                reservation.settled.resolve();
            };
            return Object.freeze({
                claim: reservation.claim,
                commit: () => settle(true),
                reject: () => settle(false),
            });
        },
    };
}
