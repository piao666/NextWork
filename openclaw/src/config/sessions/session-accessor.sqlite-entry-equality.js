class SqliteSessionMutationConflictError extends Error {
    constructor(operationLabel) {
        super(`SQLite session state changed while preparing ${operationLabel}`);
        this.name = "SqliteSessionMutationConflictError";
    }
}
export function sqliteSessionEntriesEqual(left, right) {
    if (!left || !right) {
        return left === right;
    }
    const { participants: _leftParticipants, participantCount: _leftParticipantCount, ...leftEntry } = left;
    const { participants: _rightParticipants, participantCount: _rightParticipantCount, ...rightEntry } = right;
    // Participant history is a separately mutable SQLite projection. It must not
    // invalidate logical-session compare-and-swap or leak into entry_json writes.
    return JSON.stringify(leftEntry) === JSON.stringify(rightEntry);
}
export function sqliteLifecycleTargetSnapshotsEqual(left, right) {
    return (left.length === right.length &&
        left.every((row, index) => row.sessionKey === right[index]?.sessionKey &&
            sqliteSessionEntriesEqual(row.entry, right[index]?.entry)));
}
export function assertLifecycleTargetSnapshotUnchanged(expected, current, operationLabel) {
    if (!sqliteLifecycleTargetSnapshotsEqual(expected, current)) {
        throw new SqliteSessionMutationConflictError(operationLabel);
    }
}
