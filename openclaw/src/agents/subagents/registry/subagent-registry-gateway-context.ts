/**
 * Process-level Gateway context resolver owned by the subagent registry.
 *
 * `activateSubagentRegistry` binds the live Gateway instance resolver here.
 * Detached registry work (settle wakes, restores, waits) runs outside any
 * request scope, so it must resolve its context from the instance rather
 * than from the spawning turn's request-scoped bindings, which retire with
 * that turn.
 */
import { fenceScheduledGatewayContextResolver } from "../../../gateway/scheduled-run-gateway-context.js";
import type { GatewayContextResolver } from "../../../gateway/server-methods/types.js";

let activeGatewayContextResolver: GatewayContextResolver | undefined;

/** Binds the activating Gateway instance resolver (unfenced; fence at read). */
export function setActiveSubagentGatewayContextResolver(
  resolver: GatewayContextResolver | undefined,
): void {
  activeGatewayContextResolver = resolver;
}

export function getActiveSubagentGatewayContextResolver(): GatewayContextResolver | undefined {
  return activeGatewayContextResolver;
}

/**
 * Instance-fenced resolver for scheduler-owned work: follows Gateway instance
 * replacement and yields undefined once no live instance remains.
 */
export function getFencedActiveSubagentGatewayContextResolver():
  | GatewayContextResolver
  | undefined {
  return fenceScheduledGatewayContextResolver(activeGatewayContextResolver);
}
