export function normalizeAgentRunTerminalReceipt(value) {
    const receipt = value;
    return receipt &&
        typeof receipt.runId === "string" &&
        typeof receipt.sessionId === "string" &&
        typeof receipt.turnId === "string" &&
        receipt.requested &&
        receipt.effective &&
        Array.isArray(receipt.successfulToolNames)
        ? receipt
        : undefined;
}
