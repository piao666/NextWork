import { isRecord } from "@openclaw/normalization-core/record-coerce";
const AGENT_RUN_TERMINAL_OUTCOME = Symbol.for("openclaw.agentRunTerminalOutcome");
export function recordAgentRunTerminalOutcome(result, outcome) {
    return Object.assign(result, { [AGENT_RUN_TERMINAL_OUTCOME]: outcome });
}
export function readAgentRunTerminalOutcome(result) {
    const outcome = isRecord(result) && Object.hasOwn(result, AGENT_RUN_TERMINAL_OUTCOME)
        ? Reflect.get(result, AGENT_RUN_TERMINAL_OUTCOME)
        : undefined;
    return outcome === "completed" || outcome === "failed" ? outcome : undefined;
}
