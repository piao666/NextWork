import { createSessionManagerRuntimeRegistry } from "../agent-hooks/session-manager-runtime-registry.js";
const registry = createSessionManagerRuntimeRegistry();
export function recordEmbeddedToolReceipt(sessionManager, toolCallId, details) {
    const receipts = registry.get(sessionManager) ?? new Map();
    receipts.set(toolCallId, { details });
    registry.set(sessionManager, receipts);
}
export function consumeEmbeddedToolReceipt(sessionManager, toolCallId) {
    const receipts = registry.get(sessionManager);
    const receipt = receipts?.get(toolCallId);
    if (!receipts || !receipt) {
        return undefined;
    }
    receipts.delete(toolCallId);
    if (receipts.size === 0) {
        registry.set(sessionManager, null);
    }
    return receipt;
}
