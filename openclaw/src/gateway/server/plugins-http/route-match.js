import { canonicalizePathVariant } from "../../security-path.js";
import { prefixMatchPath, resolvePluginRoutePathContext, } from "./path-context.js";
/** Returns true when a registered route matches any canonical request candidate. */
function doesPluginRouteMatchPath(route, context) {
    const routeCanonicalPath = canonicalizePathVariant(route.path);
    if (route.match === "prefix") {
        return context.candidates.some((candidate) => prefixMatchPath(candidate, routeCanonicalPath));
    }
    return context.candidates.some((candidate) => candidate === routeCanonicalPath);
}
/** Finds matching plugin routes with exact matches ordered before prefix matches. */
export function findMatchingPluginHttpRoutes(registry, context) {
    const routes = registry.httpRoutes ?? [];
    if (routes.length === 0) {
        return [];
    }
    const exactMatches = [];
    const prefixMatches = [];
    for (const route of routes) {
        if (!doesPluginRouteMatchPath(route, context)) {
            continue;
        }
        if (route.match === "prefix") {
            prefixMatches.push(route);
        }
        else {
            exactMatches.push(route);
        }
    }
    exactMatches.sort((a, b) => b.path.length - a.path.length);
    prefixMatches.sort((a, b) => b.path.length - a.path.length);
    return [...exactMatches, ...prefixMatches];
}
/** Returns the first registered plugin HTTP route for a raw request path. */
export function findRegisteredPluginHttpRoute(registry, pathname) {
    const pathContext = resolvePluginRoutePathContext(pathname);
    return findMatchingPluginHttpRoutes(registry, pathContext)[0];
}
/** Convenience predicate for checking whether a raw path is a plugin HTTP route. */
export function isRegisteredPluginHttpRoutePath(registry, pathname) {
    return findRegisteredPluginHttpRoute(registry, pathname) !== undefined;
}
