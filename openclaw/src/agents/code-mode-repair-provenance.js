const repairableFailureDetails = new WeakSet();
/** Attach host-only repair authority to one finalized Code Mode failure payload. */
export function registerRepairableCodeModeFailure(details) {
    repairableFailureDetails.add(details);
}
/** Consume repair authority from the exact host-created failure payload. */
export function consumeRepairableCodeModeFailure(details) {
    return (typeof details === "object" && details !== null && repairableFailureDetails.delete(details));
}
