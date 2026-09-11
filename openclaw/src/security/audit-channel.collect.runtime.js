// Runtime boundary for collecting channel security audit findings.
import { collectChannelSecurityFindingsCore } from "./audit-channel.js";
/** Runtime facade for channel security collection, kept mockable for audit tests. */
export function collectChannelSecurityFindings(...args) {
    return collectChannelSecurityFindingsCore(...args);
}
