/** Detects conflicting plugin HTTP routes before Gateway registration accepts them. */
import { canonicalizePathVariant } from "../gateway/security-path.js";
function prefixMatchPath(pathname, prefix) {
    return (pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}%`));
}
function doPluginHttpRoutesOverlap(a, b) {
    const aPath = canonicalizePathVariant(a.path);
    const bPath = canonicalizePathVariant(b.path);
    if (a.match === "exact" && b.match === "exact") {
        return aPath === bPath;
    }
    if (a.match === "prefix" && b.match === "prefix") {
        return prefixMatchPath(aPath, bPath) || prefixMatchPath(bPath, aPath);
    }
    const prefixRoute = a.match === "prefix" ? a : b;
    const exactRoute = a.match === "exact" ? a : b;
    return prefixMatchPath(canonicalizePathVariant(exactRoute.path), canonicalizePathVariant(prefixRoute.path));
}
/** Resolves the collision classes shared by static and lifecycle route registration. */
export function findPluginHttpRouteRegistrationConflicts(routes, candidate) {
    const canonicalCandidatePath = canonicalizePathVariant(candidate.path);
    let authOverlap;
    const canonicalMatches = [];
    for (const route of routes) {
        if (!authOverlap &&
            route.auth !== candidate.auth &&
            doPluginHttpRoutesOverlap(route, candidate)) {
            authOverlap = route;
        }
        if (route.match === candidate.match &&
            canonicalizePathVariant(route.path) === canonicalCandidatePath) {
            canonicalMatches.push(route);
        }
    }
    return { authOverlap, canonicalMatches };
}
