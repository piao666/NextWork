import { applyHttpOperatorRoleScopeCeiling, getHeader, resolveTrustedHttpOperatorScopes, } from "../http-auth-utils.js";
import { CLI_DEFAULT_OPERATOR_SCOPES, WRITE_SCOPE } from "../method-scopes.js";
/** Resolves the scopes a plugin route receives after gateway HTTP authentication. */
export function resolvePluginRouteRuntimeOperatorScopes(req, requestAuth, surface = "write-default") {
    const useTrustedScopes = surface === "trusted-operator"
        ? requestAuth.trustDeclaredOperatorScopes
        : requestAuth.authMethod === "trusted-proxy" &&
            getHeader(req, "x-openclaw-scopes") !== undefined;
    if (useTrustedScopes) {
        return resolveTrustedHttpOperatorScopes(req, requestAuth);
    }
    // Ordinary plugin routes grant only write by default; a named role can narrow
    // that grant, never replace it with the role's scopes or the CLI defaults.
    const defaultScopes = surface === "trusted-operator" ? [...CLI_DEFAULT_OPERATOR_SCOPES] : [WRITE_SCOPE];
    return applyHttpOperatorRoleScopeCeiling(defaultScopes, requestAuth);
}
