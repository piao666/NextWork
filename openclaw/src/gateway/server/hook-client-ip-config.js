/**
 * Adapts gateway network trust config to the hooks HTTP request handler.
 */
export function resolveHookClientIpConfig(cfg) {
    return {
        trustedProxies: cfg.gateway?.trustedProxies,
        allowRealIpFallback: cfg.gateway?.allowRealIpFallback === true,
    };
}
