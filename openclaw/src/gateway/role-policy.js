// Gateway connection role policy.
// Separates node-role RPCs from operator RPCs before method scope checks.
import { isNodeRoleMethod } from "./method-scopes.js";
const GATEWAY_ROLES = ["operator", "node"];
/** Parses the untrusted role claim from connect params into the closed role set. */
export function parseGatewayRole(roleRaw) {
    if (roleRaw === "operator" || roleRaw === "node") {
        return roleRaw;
    }
    return null;
}
/** Operators using shared auth may connect before device identity is established. */
export function roleCanSkipDeviceIdentity(role, sharedAuthOk) {
    return role === "operator" && sharedAuthOk;
}
/** Keeps node-originated notifications off the operator RPC surface, and vice versa. */
export function isRoleAuthorizedForMethod(role, method) {
    if (isNodeRoleMethod(method)) {
        return role === "node";
    }
    return role === "operator";
}
