// Bridges OpenClaw-managed proxy TLS trust into Undici EnvHttpProxyAgent and
// explicit ProxyAgent options without changing unrelated operator proxies.
import { isRecord as isProxyTlsRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveEnvHttpProxyAgentOptions } from "../proxy-env.js";
import { resolveActiveManagedProxyTlsOptions } from "./active-managed-proxy-tls.js";
export { resolveActiveManagedProxyTlsOptions } from "./active-managed-proxy-tls.js";
function readProxyTlsRecord(options) {
    if (!options || !("proxyTls" in options)) {
        return undefined;
    }
    return isProxyTlsRecord(options.proxyTls) ? options.proxyTls : undefined;
}
function readProxyUrlFromOptions(options) {
    if (!options) {
        return undefined;
    }
    if ("uri" in options) {
        const uri = options.uri;
        return uri instanceof URL ? uri.href : typeof uri === "string" ? uri : undefined;
    }
    if ("httpsProxy" in options || "httpProxy" in options) {
        const httpsProxy = Reflect.get(options, "httpsProxy");
        const httpProxy = Reflect.get(options, "httpProxy");
        return typeof httpsProxy === "string"
            ? httpsProxy
            : typeof httpProxy === "string"
                ? httpProxy
                : undefined;
    }
    return undefined;
}
export function addActiveManagedProxyTlsOptions(options, params) {
    const proxyTls = resolveActiveManagedProxyTlsOptions({
        proxyUrl: readProxyUrlFromOptions(options),
        env: params?.env,
    });
    if (!proxyTls) {
        return options;
    }
    const existingProxyTls = readProxyTlsRecord(options);
    // Caller-supplied proxyTls wins over managed defaults so explicit TLS policy
    // is not overwritten while still inheriting missing managed CA fields.
    return {
        ...options,
        proxyTls: {
            ...proxyTls,
            ...existingProxyTls,
        },
    };
}
/** Resolves env proxy options with managed proxy TLS attached when applicable. */
export function resolveManagedEnvHttpProxyAgentOptions(env = process.env) {
    return addActiveManagedProxyTlsOptions(resolveEnvHttpProxyAgentOptions(env), { env });
}
