import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const SECRET_EGRESS_PROXY_REGISTRY_KEY = Symbol.for("openclaw.secretEgressProxy.registry");
function getSecretEgressProxyRegistry() {
    return resolveGlobalSingleton(SECRET_EGRESS_PROXY_REGISTRY_KEY, () => ({}));
}
export function publishSecretEgressProxy(proxy) {
    const registry = getSecretEgressProxyRegistry();
    if (registry.activeProxy) {
        throw new Error("Secret egress proxy is already active in this process");
    }
    registry.activeProxy = proxy;
}
export function clearSecretEgressProxy(proxy) {
    const registry = getSecretEgressProxyRegistry();
    if (registry.activeProxy === proxy) {
        registry.activeProxy = undefined;
    }
}
export function isSecretEgressProxyActive() {
    return getSecretEgressProxyRegistry().activeProxy !== undefined;
}
/** Returns the trusted subprocess environment for one exact admitted agent run. */
export function registerSecretEgressProxyRun(run, bindings) {
    const proxy = getSecretEgressProxyRegistry().activeProxy;
    if (!proxy) {
        throw new Error("Secret egress proxy is not active in this Gateway process");
    }
    return proxy.registerRun(run, bindings);
}
