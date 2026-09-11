import { isProtectedPluginRoutePathFromContext, resolvePluginRoutePathContext, } from "./path-context.js";
import { findMatchingPluginHttpRoutes } from "./route-match.js";
/**
 * Gateway-auth decisions for plugin HTTP routes.
 */
export function matchedPluginRoutesRequireGatewayAuth(routes) {
    return routes.some((route) => route.auth === "gateway");
}
/** Returns true when a plugin path must pass gateway auth before routing. */
export function shouldEnforceGatewayAuthForPluginPath(registry, pathnameOrContext) {
    const pathContext = typeof pathnameOrContext === "string"
        ? resolvePluginRoutePathContext(pathnameOrContext)
        : pathnameOrContext;
    if (pathContext.malformedEncoding || pathContext.decodePassLimitReached) {
        return true;
    }
    if (isProtectedPluginRoutePathFromContext(pathContext)) {
        return true;
    }
    return matchedPluginRoutesRequireGatewayAuth(findMatchingPluginHttpRoutes(registry, pathContext));
}
/** Returns true only when an existing route owns authentication entirely inside its plugin. */
export function isPluginAuthenticatedRoutePath(registry, pathnameOrContext) {
    const pathContext = typeof pathnameOrContext === "string"
        ? resolvePluginRoutePathContext(pathnameOrContext)
        : pathnameOrContext;
    if (pathContext.malformedEncoding ||
        pathContext.decodePassLimitReached ||
        isProtectedPluginRoutePathFromContext(pathContext)) {
        return false;
    }
    const matchedRoutes = findMatchingPluginHttpRoutes(registry, pathContext);
    return matchedRoutes.length > 0 && matchedRoutes.every((route) => route.auth === "plugin");
}
