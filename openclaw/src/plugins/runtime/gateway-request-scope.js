// Gateway request scope tracks request-local plugin runtime context across async work.
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const PLUGIN_RUNTIME_GATEWAY_REQUEST_SCOPE_KEY = Symbol.for("openclaw.pluginRuntimeGatewayRequestScope");
const GATEWAY_CONTEXT_RESOLVERS_KEY = Symbol.for("openclaw.gatewayContextResolvers");
const pluginRuntimeGatewayRequestScope = resolveGlobalSingleton(PLUGIN_RUNTIME_GATEWAY_REQUEST_SCOPE_KEY, () => new AsyncLocalStorage());
// Built plugin chunks and source Gateway code must redeem the same host-issued owner bindings.
const gatewayContextResolvers = resolveGlobalSingleton(GATEWAY_CONTEXT_RESOLVERS_KEY, () => new WeakMap());
export function bindGatewayContextResolver(owner, resolver) {
    if (resolver) {
        gatewayContextResolvers.set(owner, resolver);
    }
}
export const getGatewayContextResolver = (owner) => gatewayContextResolvers.get(owner);
export const clearGatewayContextResolver = (owner) => gatewayContextResolvers.delete(owner);
export function getSharedGatewayContextResolver(owners) {
    const first = owners[0] ? gatewayContextResolvers.get(owners[0]) : undefined;
    // Absence permits ambient routing; incompatible owners must retain a rejecting binding.
    return owners.every((owner) => gatewayContextResolvers.get(owner) === first)
        ? first
        : () => undefined;
}
/**
 * Runs plugin gateway handlers with request-scoped context that runtime helpers can read.
 */
export function withPluginRuntimeGatewayRequestScope(scope, run) {
    return pluginRuntimeGatewayRequestScope.run(scope, run);
}
/** Runs detached plugin work against one lifecycle-fenced Gateway instance. */
export function withPluginRuntimeGatewayContextResolver(resolveGatewayContext, run, options) {
    // Scheduler-owned work must not retain the request-local client or context
    // that happened to exist when its timer was armed.
    const current = options?.inheritRequestScope === false
        ? undefined
        : pluginRuntimeGatewayRequestScope.getStore();
    const scoped = {
        ...current,
        isWebchatConnect: current?.isWebchatConnect ?? (() => false),
        resolveGatewayContext,
    };
    delete scoped.context;
    return pluginRuntimeGatewayRequestScope.run(scoped, run);
}
/** Runs work against an owned registry handle while preserving any gateway request facts. */
export function withPluginRuntimeRegistryScope(registry, run) {
    if (!registry) {
        return run();
    }
    const current = pluginRuntimeGatewayRequestScope.getStore();
    return pluginRuntimeGatewayRequestScope.run({ isWebchatConnect: () => false, ...current, pluginRegistry: registry }, run);
}
/**
 * Runs work under the current gateway request scope while attaching plugin identity.
 */
export function withPluginRuntimePluginScope(scope, run) {
    const current = pluginRuntimeGatewayRequestScope.getStore();
    const scoped = current
        ? { ...current, pluginId: scope.pluginId }
        : {
            pluginId: scope.pluginId,
            isWebchatConnect: () => false,
        };
    if (scope.pluginSource !== undefined) {
        scoped.pluginSource = scope.pluginSource;
    }
    else {
        delete scoped.pluginSource;
    }
    if (scope.pluginOrigin !== undefined) {
        scoped.pluginOrigin = scope.pluginOrigin;
    }
    else {
        delete scoped.pluginOrigin;
    }
    if (scope.pluginTrustedOfficialInstall !== undefined) {
        scoped.pluginTrustedOfficialInstall = scope.pluginTrustedOfficialInstall;
    }
    else {
        delete scoped.pluginTrustedOfficialInstall;
    }
    return pluginRuntimeGatewayRequestScope.run(scoped, run);
}
/**
 * Runs work under the current gateway request scope while attaching plugin identity.
 */
export function withPluginRuntimePluginIdScope(pluginId, run) {
    return withPluginRuntimePluginScope({ pluginId }, run);
}
/**
 * Returns the current plugin gateway request scope when called from a plugin request handler.
 */
export function getPluginRuntimeGatewayRequestScope() {
    return pluginRuntimeGatewayRequestScope.getStore();
}
