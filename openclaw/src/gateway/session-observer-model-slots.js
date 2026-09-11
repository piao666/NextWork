export function createSessionObserverModelSlots(params) {
    const demoted = new WeakSet();
    const requestGenerations = new WeakMap();
    return {
        beginRequest(state) {
            const generation = (requestGenerations.get(state) ?? 0) + 1;
            requestGenerations.set(state, generation);
            return generation;
        },
        invalidateRequest(state) {
            requestGenerations.set(state, (requestGenerations.get(state) ?? 0) + 1);
            state.activeController?.abort();
        },
        requestIsCurrent(state, generation) {
            return requestGenerations.get(state) === generation;
        },
        claim(agentId, current) {
            const resolved = params.resolve(agentId);
            if (!resolved || current?.utilityModelRef === resolved) {
                return resolved;
            }
            const occupied = [...params.states.values()].filter((state) => state !== current && state.utilityModelRef);
            if (current && demoted.has(current)) {
                if (occupied.length >= params.maxSessions) {
                    return undefined;
                }
                demoted.delete(current);
                return resolved;
            }
            if (occupied.length >= params.maxSessions) {
                const evicted = occupied
                    .filter((state) => !state.terminalHealth && !state.finalPending)
                    .toSorted((left, right) => left.lastActivityAt - right.lastActivityAt ||
                    left.sessionKey.localeCompare(right.sessionKey))[0];
                if (!evicted) {
                    return undefined;
                }
                demoted.add(evicted);
                params.demote(evicted);
            }
            return resolved;
        },
    };
}
