const IDENTIFIER_AUTHENTICATION_RANK = {
    verified: 3,
    asserted: 2,
    unverified: 1,
    mutable: 0,
};
/** Existing channels remain asserted until they opt into a more precise claim. */
export const DEFAULT_IDENTIFIER_AUTHENTICATION = "asserted";
export function meetsIdentifierAuthentication(actual, minimum) {
    return IDENTIFIER_AUTHENTICATION_RANK[actual] >= IDENTIFIER_AUTHENTICATION_RANK[minimum];
}
/** Entry and subject claims combine by taking the weaker exact-pair claim. */
export function weakestIdentifierAuthentication(entry, subject) {
    return IDENTIFIER_AUTHENTICATION_RANK[entry] <= IDENTIFIER_AUTHENTICATION_RANK[subject]
        ? entry
        : subject;
}
export function identifierAuthenticationFrom(params) {
    return (params.authentication ?? (params.dangerous ? "mutable" : DEFAULT_IDENTIFIER_AUTHENTICATION));
}
export function minimumIdentifierAuthenticationFrom(params) {
    return (params.minIdentifierAuthentication ??
        (params.mutableIdentifierMatching === "enabled" ? "mutable" : DEFAULT_IDENTIFIER_AUTHENTICATION));
}
