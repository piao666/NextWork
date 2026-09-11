import { resolvePluginApprovalRequestAllowedDecisions } from "./plugin-approvals.js";
/** Add the fail-closed deny verdict to the normalized plugin decision set. */
export function resolveCanonicalPluginApprovalRequestAllowedDecisions(params) {
    const allowedDecisions = resolvePluginApprovalRequestAllowedDecisions(params);
    return allowedDecisions.includes("deny") ? allowedDecisions : [...allowedDecisions, "deny"];
}
