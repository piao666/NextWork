// Undici runtime helpers lazily load dispatcher constructors and enforce
// OpenClaw HTTP/1, timeout, proxy TLS, and IP-safe proxy policies.
import { buildHttp1AgentOptions, buildHttp1EnvHttpProxyAgentOptions, buildHttp1ProxyAgentOptions, loadUndiciModule, } from "./undici-dispatcher-options.js";
import { withUndiciErrorDiagnostics } from "./undici-error-diagnostics.js";
/** Loads undici lazily, allowing tests to inject constructors without global side effects. */
export function loadUndiciRuntimeDeps() {
    return loadUndiciModule(["Agent", "EnvHttpProxyAgent", "ProxyAgent", "fetch"]);
}
/** Loads only the undici global-dispatcher API used by startup proxy setup. */
export function loadUndiciGlobalDispatcherDeps() {
    return loadUndiciModule([
        "Agent",
        "EnvHttpProxyAgent",
        "getGlobalDispatcher",
        "setGlobalDispatcher",
    ]);
}
/** Creates a direct undici Agent with OpenClaw's HTTP/1-only dispatcher policy. */
export function createHttp1Agent(options, timeoutMs) {
    const { Agent } = loadUndiciRuntimeDeps();
    return withUndiciErrorDiagnostics(new Agent(buildHttp1AgentOptions(options, timeoutMs)));
}
/**
 * Creates an EnvHttpProxyAgent with OpenClaw proxy TLS, IP-safe proxy pools,
 * timeout propagation, and HTTP/1-only dispatch.
 */
export function createHttp1EnvHttpProxyAgent(options, timeoutMs) {
    const { EnvHttpProxyAgent } = loadUndiciRuntimeDeps();
    return withUndiciErrorDiagnostics(new EnvHttpProxyAgent(buildHttp1EnvHttpProxyAgentOptions(options, timeoutMs)));
}
/**
 * Creates a fixed ProxyAgent with the same HTTP/1, managed TLS, timeout, and
 * IP-safe proxy connection policy used by env proxy dispatchers.
 */
export function createHttp1ProxyAgent(options, timeoutMs) {
    const { ProxyAgent } = loadUndiciRuntimeDeps();
    return withUndiciErrorDiagnostics(new ProxyAgent(buildHttp1ProxyAgentOptions(options, timeoutMs)));
}
