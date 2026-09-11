export const HEALTH_FINDING_SEVERITY_RANK = {
    info: 0,
    warning: 1,
    error: 2,
};
/** Parses CLI/config severity input into the closed health-finding severity set. */
export function parseHealthFindingSeverity(input) {
    if (input === "info" || input === "warning" || input === "error") {
        return input;
    }
    return null;
}
/** Returns whether a finding meets the configured reporting threshold. */
export function healthFindingMeetsSeverity(finding, severityMin) {
    return (HEALTH_FINDING_SEVERITY_RANK[finding.severity] >= HEALTH_FINDING_SEVERITY_RANK[severityMin]);
}
