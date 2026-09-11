import { withInProcessAgentRuntimeIdentity } from "../../gateway/in-process-agent-runtime-identity.js";
import { resolveLeastPrivilegeOperatorScopesForMethod } from "../../gateway/method-scopes.js";
import { dispatchGatewayMethodInProcess, getInProcessGatewayRequestContext, hasInProcessGatewayContext, } from "../../gateway/server-plugins.js";
import { getGatewayToolCallerIdentity } from "./gateway-caller-context.js";
import { runWithGatewaySessionSpawnContext } from "./gateway-session-spawn-context.js";
import { callGatewayTool } from "./gateway.js";
const agentToolGatewayRuntimeIdentities = new WeakMap();
/** Carry trusted runtime identity without making it enumerable or transportable. */
export function withAgentToolGatewayRuntimeIdentity(request, identity) {
    if (!identity) {
        return request;
    }
    const carried = { ...request };
    agentToolGatewayRuntimeIdentities.set(carried, identity);
    return carried;
}
const DEFAULT_IN_PROCESS_GATEWAY_REQUEST_TIMEOUT_MS = 10000;
function callerGatewayContextResolver(explicit) {
    return explicit ?? getGatewayToolCallerIdentity()?.gatewayContextResolver;
}
function bindInProcessGatewayContext(method, resolveGatewayContext) {
    const admittedContext = resolveGatewayContext();
    if (!admittedContext) {
        throw new Error(`Gateway instance unavailable for ${method}`);
    }
    const assertCurrent = () => {
        if (resolveGatewayContext() !== admittedContext) {
            throw new Error(`Gateway instance unavailable for ${method}`);
        }
    };
    return {
        assertCurrent,
        resolve: () => {
            assertCurrent();
            return admittedContext;
        },
    };
}
async function runBoundInProcessGatewayCall(boundGateway, run) {
    try {
        const result = await run(boundGateway?.resolve);
        boundGateway?.assertCurrent();
        return result;
    }
    catch (error) {
        boundGateway?.assertCurrent();
        throw error;
    }
}
export function hasInProcessGatewayToolContext() {
    const resolveGatewayContext = callerGatewayContextResolver();
    return resolveGatewayContext ? Boolean(resolveGatewayContext()) : hasInProcessGatewayContext();
}
export function getInProcessGatewayToolContext(explicitResolver) {
    const resolveGatewayContext = callerGatewayContextResolver(explicitResolver);
    return resolveGatewayContext ? resolveGatewayContext() : getInProcessGatewayRequestContext();
}
/**
 * Dispatches a request-shaped built-in tool call through the local Gateway
 * router without opening a loopback transport. Outside a Gateway process, the
 * same request falls back to the ordinary Gateway client.
 */
async function callAgentToolGatewayRequestBound(request, resolveGatewayContext, runtimeIdentity) {
    const boundGateway = resolveGatewayContext
        ? bindInProcessGatewayContext(request.method, resolveGatewayContext)
        : undefined;
    if (!hasInProcessGatewayContext(boundGateway?.resolve)) {
        if (runtimeIdentity) {
            throw new Error("trusted agent runtime identity requires in-process Gateway dispatch");
        }
        if (boundGateway) {
            throw new Error(`Gateway instance unavailable for ${request.method}`);
        }
        const { callGateway } = await import("../../gateway/call.js");
        const { agentRunTracking: _agentRunTracking, agentToolCaller: _agentToolCaller, ...wireRequest } = request;
        return await callGateway(wireRequest);
    }
    const scopes = request.scopes ?? resolveLeastPrivilegeOperatorScopesForMethod(request.method, request.params);
    const timeoutMs = request.timeoutMs === null
        ? undefined
        : (request.timeoutMs ?? DEFAULT_IN_PROCESS_GATEWAY_REQUEST_TIMEOUT_MS);
    const dispatchOptions = {
        forceSyntheticClient: true,
        ...(request.agentRunTracking ? { agentRunTracking: request.agentRunTracking } : {}),
        ...(request.agentToolCaller ? { agentToolCaller: request.agentToolCaller } : {}),
        syntheticScopes: scopes,
        ...(request.expectFinal !== undefined ? { expectFinal: request.expectFinal } : {}),
        ...(request.onAccepted ? { onAccepted: request.onAccepted } : {}),
        ...(request.onSignalAbort
            ? {
                onSignalAbort: () => request.onSignalAbort?.((method, params, options) => callAgentToolGatewayRequestBound({ method, params, ...options }, boundGateway?.resolve ?? resolveGatewayContext, runtimeIdentity)),
            }
            : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(boundGateway ? { resolveGatewayContext: boundGateway.resolve } : {}),
    };
    return await runBoundInProcessGatewayCall(boundGateway, async () => await dispatchGatewayMethodInProcess(request.method, (request.params ?? {}), withInProcessAgentRuntimeIdentity(dispatchOptions, runtimeIdentity)));
}
export const callAgentToolGatewayRequest = async (request) => {
    return await callAgentToolGatewayRequestBound(request, callerGatewayContextResolver(), agentToolGatewayRuntimeIdentities.get(request));
};
async function callInProcessGatewayToolBound(method, params, options, fallback) {
    const scopes = resolveLeastPrivilegeOperatorScopesForMethod(method, params);
    const resolveGatewayContext = callerGatewayContextResolver(options.resolveGatewayContext);
    const boundGateway = resolveGatewayContext
        ? bindInProcessGatewayContext(method, resolveGatewayContext)
        : undefined;
    if (hasInProcessGatewayContext(boundGateway?.resolve)) {
        return await runBoundInProcessGatewayCall(boundGateway, async (boundResolver) => await dispatchGatewayMethodInProcess(method, params, {
            forceSyntheticClient: true,
            syntheticScopes: scopes,
            ...(options.sessionCreation ? { sessionCreation: options.sessionCreation } : {}),
            ...(options.sessionMutationCommitGuard
                ? { sessionMutationCommitGuard: options.sessionMutationCommitGuard }
                : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.timeoutMs !== undefined && options.timeoutMs !== null
                ? { timeoutMs: options.timeoutMs }
                : {}),
            ...(boundResolver ? { resolveGatewayContext: boundResolver } : {}),
        }));
    }
    if (boundGateway) {
        throw new Error(`Gateway instance unavailable for ${method}`);
    }
    return await fallback(scopes);
}
export const callInProcessGatewayTool = async (method, params, options = {}) => {
    return await callInProcessGatewayToolBound(method, params, options, async (scopes) => callGatewayTool(method, {}, params, { scopes }));
};
export async function callInProcessGatewayToolWithCreation(method, params, creation, options = {}) {
    return await callInProcessGatewayToolBound(method, params, { ...options, sessionCreation: creation }, async (scopes) => {
        // The fallback is a real local Gateway request. Carry spawn policy only in
        // the signed agent-runtime identity token, never in model-authored params.
        if (creation.via !== "spawn" || !creation.inheritedToolPolicy) {
            return await callGatewayTool(method, {}, params, {
                scopes,
                ...(options.signal ? { signal: options.signal } : {}),
                ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            });
        }
        return await runWithGatewaySessionSpawnContext({
            ...(creation.completionOwnerSessionKey
                ? { completionOwnerSessionKey: creation.completionOwnerSessionKey }
                : {}),
            inheritedToolPolicy: creation.inheritedToolPolicy,
        }, () => callGatewayTool(method, {}, params, {
            scopes,
            requireAgentRuntimeIdentity: true,
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        }));
    });
}
