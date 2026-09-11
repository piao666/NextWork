import { isDeepStrictEqual } from "node:util";
/** Serializes reconciliation sweeps against dispatches and deduplicates exact requests. */
export function coordinateWorkerPlacementDispatch(service) {
    let activeDispatchCount = 0;
    let placementFence;
    // A sweep can join an environment pass that began before the sweep. Keep its predecessor
    // separate from the fence tail so recovery waits for older exclusive work, never the sweep
    // it completes or exclusive work queued behind that sweep.
    let reconciliationSweep;
    const dispatchIdleWaiters = new Set();
    const waitForDispatchIdle = () => {
        if (activeDispatchCount === 0) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            dispatchIdleWaiters.add(resolve);
        });
    };
    const runReconciliation = (operation) => {
        if (reconciliationSweep) {
            return reconciliationSweep.promise;
        }
        const predecessor = placementFence;
        const sweep = {
            predecessor,
            promise: Promise.resolve(),
            acceptingJoins: true,
            joinedRecoveries: new Set(),
        };
        const current = (async () => {
            try {
                if (predecessor) {
                    await predecessor.promise.catch(() => undefined);
                }
                await waitForDispatchIdle();
                await operation();
            }
            finally {
                // Close admission before draining so late recoveries queue behind the existing fence.
                sweep.acceptingJoins = false;
                await Promise.allSettled(sweep.joinedRecoveries);
                if (reconciliationSweep === sweep) {
                    reconciliationSweep = undefined;
                }
                if (placementFence === sweep) {
                    placementFence = undefined;
                }
            }
        })();
        sweep.promise = current;
        reconciliationSweep = sweep;
        placementFence = sweep;
        return current;
    };
    const runExclusivePlacementOperation = (operation) => {
        const current = (async () => {
            const pendingFence = placementFence;
            if (pendingFence) {
                await pendingFence.promise.catch(() => undefined);
            }
            await waitForDispatchIdle();
            return await operation();
        })();
        const barrier = current.then(() => undefined, () => undefined);
        const exclusive = { promise: barrier };
        placementFence = exclusive;
        return current.finally(() => {
            if (placementFence === exclusive) {
                placementFence = undefined;
            }
        });
    };
    const runPlacementOperation = async (operation) => {
        for (;;) {
            const pendingFence = placementFence;
            if (!pendingFence) {
                break;
            }
            await pendingFence.promise.catch(() => undefined);
        }
        activeDispatchCount += 1;
        try {
            return await operation();
        }
        finally {
            activeDispatchCount -= 1;
            if (activeDispatchCount === 0) {
                const waiters = [...dispatchIdleWaiters];
                dispatchIdleWaiters.clear();
                for (const resolve of waiters) {
                    resolve();
                }
            }
        }
    };
    const dispatchInFlight = new Map();
    const moveInFlight = new Map();
    const joinOperation = async (operation, authorize) => {
        // Shared placement work must never inherit another caller's authority across an await.
        authorize?.();
        const result = await operation;
        authorize?.();
        return result;
    };
    return {
        isPlacementOperationInFlight: (sessionId) => dispatchInFlight.has(sessionId) || moveInFlight.has(sessionId),
        dispatch: async (request, onTransition, authorize) => {
            const inFlight = dispatchInFlight.get(request.sessionId);
            if (inFlight) {
                if (!isDeepStrictEqual(inFlight.request, request)) {
                    throw new Error(`Session ${request.sessionKey} is already dispatching another request`);
                }
                return await joinOperation(inFlight.operation, authorize);
            }
            const operation = runPlacementOperation(() => service.dispatch(request, onTransition, authorize));
            dispatchInFlight.set(request.sessionId, { request, operation });
            try {
                return await operation;
            }
            finally {
                if (dispatchInFlight.get(request.sessionId)?.operation === operation) {
                    dispatchInFlight.delete(request.sessionId);
                }
            }
        },
        forceDestroyEnvironment: (environmentId, onCleanupError) => runExclusivePlacementOperation(() => service.forceDestroyEnvironment(environmentId, onCleanupError)),
        move: async (request, onTransition, authorize) => {
            const inFlight = moveInFlight.get(request.sessionId);
            if (inFlight) {
                if (!isDeepStrictEqual(inFlight.request, request)) {
                    throw new Error(`Session ${request.sessionKey} is already moving to another target`);
                }
                return await joinOperation(inFlight.operation, authorize);
            }
            const operation = runExclusivePlacementOperation(() => service.move(request, onTransition, authorize));
            moveInFlight.set(request.sessionId, { request, operation });
            try {
                return await operation;
            }
            finally {
                if (moveInFlight.get(request.sessionId)?.operation === operation) {
                    moveInFlight.delete(request.sessionId);
                }
            }
        },
        reclaim: async (request, authorize, beforeDrain) => await runExclusivePlacementOperation(() => service.reclaim(request, authorize, beforeDrain)),
        reconcile: (mode) => runReconciliation(() => service.reconcile(mode)),
        reconcileActive: (environmentId) => environmentId === undefined
            ? runReconciliation(() => service.reconcileActive())
            : runExclusivePlacementOperation(() => service.reconcileActive(environmentId)),
        resumeProvisioning: (placement, reconcileEnvironmentCore) => {
            const sweep = reconciliationSweep;
            if (sweep?.acceptingJoins) {
                const recovery = (async () => {
                    if (sweep.predecessor) {
                        await sweep.predecessor.promise.catch(() => undefined);
                    }
                    // The sweep fence blocks new dispatches. Its environment pass still joins only after
                    // dispatches admitted before that fence and older exclusive work have drained.
                    await waitForDispatchIdle();
                    return await service.resumeProvisioning(placement, reconcileEnvironmentCore);
                })();
                sweep.joinedRecoveries.add(recovery);
                return recovery;
            }
            return runExclusivePlacementOperation(() => service.resumeProvisioning(placement, reconcileEnvironmentCore));
        },
    };
}
