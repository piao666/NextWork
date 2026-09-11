import { createRequire } from "node:module";
import net from "node:net";
import { isRecord as isObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { addActiveManagedProxyTlsOptions } from "./proxy/managed-proxy-undici.js";
import { withUndiciErrorDiagnostics } from "./undici-error-diagnostics.js";
import { resolveUndiciAutoSelectFamilyConnectOptions } from "./undici-family-policy.js";
const TEST_UNDICI_RUNTIME_DEPS_KEY = "__OPENCLAW_TEST_UNDICI_RUNTIME_DEPS__";
const requireUndici = createRequire(import.meta.url);
// Guarded fetch dispatchers intentionally stay on HTTP/1.1. Undici 8 enables
// HTTP/2 ALPN by default, but dispatcher overrides are unreliable on that path.
const HTTP1_ONLY_DISPATCHER_OPTIONS = Object.freeze({
    allowH2: false,
});
export function loadUndiciModule(requiredExports) {
    const override = globalThis[TEST_UNDICI_RUNTIME_DEPS_KEY];
    if (isObjectRecord(override) &&
        requiredExports.every((key) => typeof override[key] === "function")) {
        return override;
    }
    return requireUndici("undici");
}
function stripIpServernameFromConnectOptions(options) {
    if (!isObjectRecord(options) || typeof options.servername !== "string") {
        return options;
    }
    const servername = options.servername.replace(/^\[|\]$/g, "");
    if (net.isIP(servername) === 0) {
        return options;
    }
    const next = { ...options };
    delete next.servername;
    return next;
}
function stripIpServernameFromConnect(connect) {
    if (typeof connect !== "function") {
        return connect;
    }
    return (options, callback) => connect(stripIpServernameFromConnectOptions(options), callback);
}
function createIpSafeProxyClientFactory() {
    return (origin, options) => {
        // HTTPS proxies addressed by IP must not pass the IP literal as TLS SNI.
        const clientOptions = isObjectRecord(options)
            ? { ...options, connect: stripIpServernameFromConnect(options.connect) }
            : options;
        return createUndiciPool(origin, clientOptions);
    };
}
function createUndiciClient(origin, options) {
    const { Client } = loadUndiciModule(["Client"]);
    return withUndiciErrorDiagnostics(new Client(origin, options));
}
function createUndiciPool(origin, options) {
    const { Pool } = loadUndiciModule(["Pool"]);
    const poolOptions = isObjectRecord(options) ? options : {};
    return withUndiciErrorDiagnostics(new Pool(origin, {
        ...poolOptions,
        factory: createUndiciClient,
    }));
}
function createUndiciOriginDispatcher(origin, options) {
    return isObjectRecord(options) && options.connections === 1
        ? createUndiciClient(origin, options)
        : createUndiciPool(origin, options);
}
function addUndiciAgentFactory(options) {
    if ("factory" in options) {
        return options;
    }
    return {
        ...options,
        factory: createUndiciOriginDispatcher,
    };
}
function addIpSafeProxyClientFactory(options) {
    if ("clientFactory" in options) {
        return options;
    }
    // Caller factories own their connection policy and must not be replaced.
    return {
        ...options,
        clientFactory: createIpSafeProxyClientFactory(),
    };
}
function applyMissingConnectOptions(connect, defaults) {
    for (const [key, value] of Object.entries(defaults)) {
        if (!(key in connect)) {
            connect[key] = value;
        }
    }
}
function withHttp1OnlyDispatcherOptions(options, timeoutMs, applyTo) {
    const base = {};
    if (options) {
        Object.assign(base, options);
    }
    Object.assign(base, HTTP1_ONLY_DISPATCHER_OPTIONS);
    const baseRecord = base;
    const targets = applyTo ?? { connect: true };
    const autoSelectConnect = resolveUndiciAutoSelectFamilyConnectOptions();
    if (autoSelectConnect && targets.connect && typeof baseRecord.connect !== "function") {
        const connect = isObjectRecord(baseRecord.connect) ? baseRecord.connect : {};
        applyMissingConnectOptions(connect, autoSelectConnect);
        baseRecord.connect = connect;
    }
    if (autoSelectConnect && targets.proxyTls) {
        const proxyTls = isObjectRecord(baseRecord.proxyTls) ? baseRecord.proxyTls : {};
        applyMissingConnectOptions(proxyTls, autoSelectConnect);
        baseRecord.proxyTls = proxyTls;
    }
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        const normalizedTimeoutMs = Math.floor(timeoutMs);
        baseRecord.bodyTimeout = normalizedTimeoutMs;
        baseRecord.headersTimeout = normalizedTimeoutMs;
        if (targets.connect && typeof baseRecord.connect !== "function") {
            baseRecord.connect = {
                ...(isObjectRecord(baseRecord.connect) ? baseRecord.connect : {}),
                timeout: normalizedTimeoutMs,
            };
        }
        if (targets.proxyTls) {
            baseRecord.proxyTls = {
                ...(isObjectRecord(baseRecord.proxyTls) ? baseRecord.proxyTls : {}),
                timeout: normalizedTimeoutMs,
            };
        }
    }
    return base;
}
export function buildHttp1AgentOptions(options, timeoutMs) {
    return addUndiciAgentFactory(withHttp1OnlyDispatcherOptions(options, timeoutMs));
}
export function buildHttp1EnvHttpProxyAgentOptions(options, timeoutMs) {
    // Undici 8.7 began forwarding plain HTTP by default. OpenClaw keeps CONNECT
    // tunneling so managed and explicit proxies retain one target-isolation contract.
    const proxyOptions = { proxyTunnel: true, ...options };
    return withHttp1OnlyDispatcherOptions(addIpSafeProxyClientFactory(addUndiciAgentFactory(addActiveManagedProxyTlsOptions(proxyOptions) ?? proxyOptions)), timeoutMs, { connect: true, proxyTls: true });
}
export function buildHttp1ProxyAgentOptions(options, timeoutMs) {
    const normalized = typeof options === "string" || options instanceof URL
        ? { uri: options.toString() }
        : { ...options };
    const proxyOptions = { proxyTunnel: true, ...normalized };
    return withHttp1OnlyDispatcherOptions(addIpSafeProxyClientFactory(addUndiciAgentFactory(addActiveManagedProxyTlsOptions(proxyOptions))), timeoutMs, { proxyTls: true });
}
