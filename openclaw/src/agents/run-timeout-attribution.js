/** Agent run phases used when attributing timeout/cancellation sources. */
const AGENT_RUN_TIMEOUT_PHASES = [
    "queue",
    "preflight",
    "provider",
    "post_turn",
    "gateway_draining",
];
const AGENT_RUN_TIMEOUT_PHASE_SET = new Set(AGENT_RUN_TIMEOUT_PHASES);
/** Normalizes raw timeout phase metadata into a known agent run phase. */
export function normalizeAgentRunTimeoutPhase(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value.trim();
    return AGENT_RUN_TIMEOUT_PHASE_SET.has(normalized)
        ? normalized
        : undefined;
}
/** Normalizes provider-started timeout attribution metadata. */
export { asBoolean as normalizeProviderStarted } from "../utils/boolean.js";
