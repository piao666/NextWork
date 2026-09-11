function normalizeGatewayScope(gatewayUrl, includeSearch) {
    const trimmed = gatewayUrl.trim();
    if (!trimmed) {
        return "default";
    }
    try {
        const browserLocation = globalThis.location;
        const base = browserLocation
            ? `${browserLocation.protocol}//${browserLocation.host}${browserLocation.pathname || "/"}`
            : undefined;
        const parsed = base ? new URL(trimmed, base) : new URL(trimmed);
        const pathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "") || parsed.pathname;
        return `${parsed.protocol}//${parsed.host}${pathname}${includeSearch ? parsed.search : ""}`;
    }
    catch {
        return trimmed;
    }
}
/** Normalizes the gateway URL scope used for origin-bound device tokens. */
export function gatewayOriginScope(gatewayUrl) {
    return normalizeGatewayScope(gatewayUrl, false);
}
/** Normalizes the gateway URL scope used for browser credential records. */
export function gatewayCredentialScope(gatewayUrl) {
    return normalizeGatewayScope(gatewayUrl, true);
}
