const assignmentSources = new WeakMap();
export function setSecretAssignmentSource(assignment, source) {
    assignmentSources.set(assignment, source);
}
export function getSecretAssignmentSource(assignment) {
    return assignmentSources.get(assignment) ?? "config";
}
