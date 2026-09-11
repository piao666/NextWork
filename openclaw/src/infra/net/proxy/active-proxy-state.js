let activeProxyUrl;
let activeProxyLoopbackMode;
let activeProxyTlsOptions;
let activeProxyRegistrationCount = 0;
function parseActiveManagedProxyLoopbackMode(value) {
    if (value === "gateway-only" || value === "proxy" || value === "block") {
        return value;
    }
    return undefined;
}
function readInheritedActiveManagedProxyLoopbackMode() {
    if (process.env["OPENCLAW_PROXY_ACTIVE"] !== "1") {
        return undefined;
    }
    // Child processes inherit loopback policy through env even when they do not
    // own the in-process proxy registration.
    return (parseActiveManagedProxyLoopbackMode(process.env["OPENCLAW_PROXY_LOOPBACK_MODE"]) ??
        "gateway-only");
}
/** Registers the active managed proxy, sharing identical nested registrations. */
export function registerActiveManagedProxyUrl(proxyUrl, options = "gateway-only") {
    const normalizedProxyUrl = new URL(proxyUrl.href);
    const loopbackMode = typeof options === "string" ? options : (options.loopbackMode ?? "gateway-only");
    const proxyTls = typeof options === "string" ? undefined : options.proxyTls;
    if (activeProxyUrl !== undefined) {
        if (activeProxyUrl.href !== normalizedProxyUrl.href) {
            throw new Error("proxy: cannot activate a managed proxy while another proxy is active; " +
                "stop the current proxy before changing proxy.proxyUrl.");
        }
        if (activeProxyLoopbackMode !== loopbackMode) {
            throw new Error("proxy: cannot activate a managed proxy with a different proxy.loopbackMode while another proxy is active; " +
                "stop the current proxy before changing proxy.loopbackMode.");
        }
        if (!areProxyTlsOptionsEqual(activeProxyTlsOptions, proxyTls)) {
            throw new Error("proxy: cannot activate a managed proxy with different proxy TLS options while another proxy is active; " +
                "stop the current proxy before changing proxy.tls.");
        }
        // Identical registrations are nested scopes; keep proxy state alive until
        // every owner stops its returned handle.
        activeProxyRegistrationCount += 1;
        return {
            proxyUrl: activeProxyUrl,
            loopbackMode,
            proxyTls: activeProxyTlsOptions,
            stopped: false,
        };
    }
    activeProxyUrl = normalizedProxyUrl;
    activeProxyLoopbackMode = loopbackMode;
    activeProxyTlsOptions = proxyTls;
    activeProxyRegistrationCount = 1;
    return { proxyUrl: activeProxyUrl, loopbackMode, proxyTls, stopped: false };
}
function areProxyTlsOptionsEqual(left, right) {
    return left?.ca === right?.ca;
}
/** Stops one registration scope and clears active proxy state after the last owner. */
export function stopActiveManagedProxyRegistration(registration) {
    if (registration.stopped) {
        return;
    }
    registration.stopped = true;
    if (activeProxyUrl?.href !== registration.proxyUrl.href) {
        return;
    }
    activeProxyRegistrationCount = Math.max(0, activeProxyRegistrationCount - 1);
    if (activeProxyRegistrationCount === 0) {
        activeProxyUrl = undefined;
        activeProxyLoopbackMode = undefined;
        activeProxyTlsOptions = undefined;
    }
}
/** Returns local loopback policy from in-process state or inherited proxy env. */
export function getActiveManagedProxyLoopbackMode() {
    return activeProxyLoopbackMode ?? readInheritedActiveManagedProxyLoopbackMode();
}
/** Returns the in-process managed proxy URL, if this process owns the proxy. */
export function getActiveManagedProxyUrl() {
    return activeProxyUrl;
}
/** Returns the active managed proxy TLS options used by undici/proxyline dispatchers. */
export function getActiveManagedProxyTlsOptions() {
    return activeProxyTlsOptions;
}
