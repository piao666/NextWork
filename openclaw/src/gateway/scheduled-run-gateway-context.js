/**
 * Supplies a Gateway request context to scheduler-owned agent runs.
 *
 * Timer ticks, hook dispatch queues, and heartbeat wakeups have no Gateway
 * request of their own, so trusted built-in tools (terminal, dashboard) resolve
 * no context and fail mid-run. RPC-triggered runs already inherit a scope from
 * their caller and must keep it.
 */
import { withPluginRuntimeGatewayContextResolver } from "../plugins/runtime/gateway-request-scope.js";
export function fenceScheduledGatewayContextResolver(resolveGatewayContext) {
    if (!resolveGatewayContext) {
        return undefined;
    }
    return () => {
        const context = resolveGatewayContext();
        return context?.resolveGatewayContext?.() ?? undefined;
    };
}
/**
 * Runs scheduler-owned work with a Gateway context.
 *
 * Detached work replaces any request scope inherited when it was queued or
 * armed. Caller-owned work must stay outside this boundary.
 */
export async function runWithScheduledGatewayContext(params) {
    const resolveGatewayContext = params.resolveGatewayContext;
    if (!resolveGatewayContext) {
        return await params.run();
    }
    return await withPluginRuntimeGatewayContextResolver(resolveGatewayContext, params.run, {
        inheritRequestScope: false,
    });
}
