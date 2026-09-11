export function agentTerminalOwnerMatches(owner, expected) {
    if (owner?.kind !== "agent") {
        return false;
    }
    return (owner.agentSessionKey === expected.agentSessionKey &&
        owner.agentSessionId === expected.agentSessionId &&
        owner.agentId === expected.agentId);
}
export function terminalTaskOwnerMatches(owner, taskId) {
    // SAFETY: taskId is manager-private metadata added only to host-minted agent owners.
    return owner?.kind === "agent" && owner.taskId === taskId;
}
function drainKey(owner) {
    return JSON.stringify([owner.agentSessionKey, owner.agentSessionId, owner.agentId]);
}
export class AgentTerminalSessionDrainTracker {
    active = new Set();
    waiters = new Map();
    exiting = new Set();
    begin(owner, hasWork) {
        const key = drainKey(owner);
        this.active.add(key);
        let resolveDrain;
        const drained = new Promise((resolve) => {
            resolveDrain = resolve;
            const waiters = this.waiters.get(key) ?? new Set();
            waiters.add(resolve);
            this.waiters.set(key, waiters);
        });
        this.resolveIfIdle(owner, hasWork);
        let released = false;
        return {
            drained,
            hasWork,
            release: () => {
                if (released) {
                    return;
                }
                released = true;
                this.active.delete(key);
                const waiters = this.waiters.get(key);
                waiters?.delete(resolveDrain);
                if (waiters?.size === 0) {
                    this.waiters.delete(key);
                }
            },
        };
    }
    isActive(owner) {
        return this.active.has(drainKey(owner));
    }
    trackExit(session) {
        this.exiting.add(session);
    }
    observeExit(session) {
        this.exiting.delete(session);
    }
    hasExiting(owner) {
        return [...this.exiting].some((session) => agentTerminalOwnerMatches(session.owner, owner));
    }
    resolveIfIdle(owner, hasWork) {
        if (hasWork()) {
            return;
        }
        const key = drainKey(owner);
        const waiters = this.waiters.get(key);
        if (!waiters) {
            return;
        }
        this.waiters.delete(key);
        for (const resolve of waiters) {
            resolve();
        }
    }
}
