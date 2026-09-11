import { buildAgentMainSessionKey } from "../../routing/session-key.js";
/** Resolves the configured main session identity for one agent and session scope. */
export function resolveCanonicalMainSessionKey(params) {
    return params.sessionScope === "global" ? "global" : buildAgentMainSessionKey(params);
}
