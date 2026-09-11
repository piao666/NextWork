// Gateway operator scope constants.
// Defines the closed set accepted by connection auth and method policy.
export const ADMIN_SCOPE = "operator.admin";
export const READ_SCOPE = "operator.read";
export const WRITE_SCOPE = "operator.write";
export const APPROVALS_SCOPE = "operator.approvals";
export const QUESTIONS_SCOPE = "operator.questions";
export const PAIRING_SCOPE = "operator.pairing";
export const TALK_SCOPE = "operator.talk";
export const TALK_SECRETS_SCOPE = "operator.talk.secrets";
const KNOWN_OPERATOR_SCOPE_VALUES = [
    ADMIN_SCOPE,
    READ_SCOPE,
    WRITE_SCOPE,
    APPROVALS_SCOPE,
    QUESTIONS_SCOPE,
    PAIRING_SCOPE,
    TALK_SCOPE,
    TALK_SECRETS_SCOPE,
];
const KNOWN_OPERATOR_SCOPES = new Set(KNOWN_OPERATOR_SCOPE_VALUES);
/** Narrows untrusted auth-token scope entries to the gateway's closed scope set. */
export function isOperatorScope(value) {
    return typeof value === "string" && KNOWN_OPERATOR_SCOPES.has(value);
}
/** Filters unknown strings down to unique operator scopes; undefined stays undefined. */
export function normalizeOperatorScopeList(scopes) {
    if (!Array.isArray(scopes)) {
        return undefined;
    }
    const normalized = [];
    for (const scope of scopes) {
        if (isOperatorScope(scope) && !normalized.includes(scope)) {
            normalized.push(scope);
        }
    }
    return normalized;
}
