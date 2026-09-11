import { normalizeLowercaseStringOrEmpty as normalizeApi } from "@openclaw/normalization-core/string-coerce";
function normalizeBaseUrl(value) {
    if (typeof value !== "string") {
        return "";
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return "";
    }
    try {
        const url = new URL(trimmed);
        url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
        return url.toString();
    }
    catch {
        return trimmed.replace(/\/+$/u, "");
    }
}
export function modelTransportRoutesMatch(catalogRoute, configuredRoute) {
    const catalogApi = normalizeApi(catalogRoute.api);
    const catalogBaseUrl = normalizeBaseUrl(catalogRoute.baseUrl);
    return ((normalizeApi(configuredRoute.api) || catalogApi) === catalogApi &&
        (normalizeBaseUrl(configuredRoute.baseUrl) || catalogBaseUrl) === catalogBaseUrl);
}
/** Returns one unambiguous physical catalog route for destructive config cleanup. */
export function resolveUniqueCatalogModelRoute(catalogRoutes, configuredRoute) {
    let match;
    for (const route of catalogRoutes ?? []) {
        if (!modelTransportRoutesMatch(route, configuredRoute)) {
            continue;
        }
        if (match) {
            return undefined;
        }
        match = route;
    }
    return match;
}
/** Capabilities belong to the catalog route; config owns them only for a different/custom route. */
export function resolveCatalogOwnedModelCompat(params) {
    if (!params.catalogRoute) {
        return params.configuredCompat;
    }
    return modelTransportRoutesMatch(params.catalogRoute, params.configuredRoute ?? {})
        ? params.catalogCompat
        : params.configuredCompat;
}
