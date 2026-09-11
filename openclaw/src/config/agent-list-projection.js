import { listAgentEntries } from "../agents/agent-scope.js";
/** Attach the non-serialized list projection used by legacy runtime consumers. */
export function attachAgentListProjection(config) {
    const agents = config.agents;
    if (!agents || typeof agents !== "object" || Array.isArray(agents)) {
        return config;
    }
    Object.defineProperty(agents, "list", {
        configurable: true,
        enumerable: false,
        value: listAgentEntries(config),
        writable: false,
    });
    return config;
}
