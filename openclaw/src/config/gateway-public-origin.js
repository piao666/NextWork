export function resolveGatewayPublicOrigin(config) {
    const raw = config?.gateway?.publicOrigin?.trim();
    if (!raw) {
        return undefined;
    }
    try {
        const parsed = new URL(raw);
        return parsed.pathname === "/" && !parsed.search && !parsed.hash ? parsed.origin : undefined;
    }
    catch {
        return undefined;
    }
}
