function addIndexed(index, connId, value) {
    const values = index.get(connId) ?? new Set();
    values.add(value);
    index.set(connId, values);
}
function removeIndexed(index, connId, value) {
    const values = index.get(connId);
    values?.delete(value);
    if (values?.size === 0) {
        index.delete(connId);
    }
}
/** Reverse indexes live sessions and in-flight opens by their browser connection. */
export class TerminalConnectionIndex {
    sessions = new Map();
    pendingOpens = new Map();
    addSession(connId, sessionId) {
        addIndexed(this.sessions, connId, sessionId);
    }
    removeSession(connId, sessionId) {
        removeIndexed(this.sessions, connId, sessionId);
    }
    sessionIds(connId) {
        const ids = this.sessions.get(connId);
        return ids ? [...ids] : undefined;
    }
    clearSessions(connId) {
        this.sessions.delete(connId);
    }
    addPendingOpen(connId, pending) {
        addIndexed(this.pendingOpens, connId, pending);
    }
    removePendingOpen(connId, pending) {
        removeIndexed(this.pendingOpens, connId, pending);
    }
    pendingFor(connId) {
        const pending = this.pendingOpens.get(connId);
        return pending ? [...pending] : undefined;
    }
}
