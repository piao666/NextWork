/** Carries a canonical terminal outcome when an embedded attempt exits by throwing. */
export class AgentRunTerminalOutcomeError extends Error {
    terminalOutcome;
    constructor(error, terminalOutcome) {
        super(error instanceof Error ? error.message : String(error), { cause: error });
        this.name = "AgentRunTerminalOutcomeError";
        this.terminalOutcome = terminalOutcome;
    }
}
/** Finds a canonical terminal outcome through ordinary error wrapper boundaries. */
export function findAgentRunTerminalOutcome(error) {
    let candidate = error;
    const seen = new Set();
    while (candidate && typeof candidate === "object" && !seen.has(candidate)) {
        seen.add(candidate);
        if (candidate instanceof AgentRunTerminalOutcomeError) {
            return candidate.terminalOutcome;
        }
        candidate = candidate.cause;
    }
    return undefined;
}
