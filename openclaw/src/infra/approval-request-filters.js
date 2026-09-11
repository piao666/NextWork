// Filters approval requests by agent and session patterns.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { compileSafeRegex, testRegexWithBoundedInput } from "../security/safe-regex.js";
/** Matches session filters as literal substrings first, then bounded safe regexes. */
export function matchesApprovalRequestSessionFilter(sessionKey, patterns) {
    return patterns.some((pattern) => {
        if (sessionKey.includes(pattern)) {
            return true;
        }
        const regex = compileSafeRegex(pattern);
        return regex ? testRegexWithBoundedInput(regex, sessionKey) : false;
    });
}
/**
 * Applies optional approval request filters for agent ids and session keys.
 * Agent id can be parsed from the session key only when the caller opts in.
 */
export function matchesApprovalRequestFilters(params) {
    if (params.agentFilter?.length) {
        const explicitAgentId = normalizeOptionalString(params.request.agentId);
        const sessionAgentId = params.fallbackAgentIdFromSessionKey
            ? (parseAgentSessionKey(params.request.sessionKey)?.agentId ?? undefined)
            : undefined;
        const agentId = explicitAgentId ?? sessionAgentId;
        if (!agentId || !params.agentFilter.includes(agentId)) {
            return false;
        }
    }
    if (params.sessionFilter?.length) {
        const sessionKey = normalizeOptionalString(params.request.sessionKey);
        if (!sessionKey || !matchesApprovalRequestSessionFilter(sessionKey, params.sessionFilter)) {
            return false;
        }
    }
    return true;
}
