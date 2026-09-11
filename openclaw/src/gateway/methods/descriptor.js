// Gateway method descriptor types define the reusable contract shared by core, plugin, channel, and auxiliary methods.
import { normalizePluginGatewayMethodScope } from "../../shared/gateway-method-policy.js";
import { ADMIN_SCOPE } from "../operator-scopes.js";
/** Scope marker for methods that only authenticated node clients may call. */
export const NODE_GATEWAY_METHOD_SCOPE = "node";
/** Scope marker for methods whose handler derives the required operator scope at runtime. */
export const DYNAMIC_GATEWAY_METHOD_SCOPE = "dynamic";
/** Creates a plugin-owned method descriptor with plugin namespace scope normalization. */
export function createPluginGatewayMethodDescriptor(params) {
    const normalizedScope = normalizePluginGatewayMethodScope(params.name, params.scope).scope;
    return {
        name: params.name,
        handler: params.handler,
        owner: { kind: "plugin", pluginId: params.pluginId },
        profileAccess: params.profileAccess ?? "required",
        scope: normalizedScope ?? ADMIN_SCOPE,
    };
}
