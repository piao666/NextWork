import { runAfterReplyOperationClear } from "./reply-run-registry.js";
const typingByReplyOperation = new WeakMap();
/** Keep one feedback controller attached to the task that owns a reply run. */
export function bindReplyOperationTyping(operation, typing) {
    if (typingByReplyOperation.has(operation)) {
        return;
    }
    typingByReplyOperation.set(operation, typing);
    runAfterReplyOperationClear(operation, () => {
        if (typingByReplyOperation.get(operation) !== typing) {
            return;
        }
        typingByReplyOperation.delete(operation);
        typing.cleanup();
    });
}
/** Refresh the continuing task's feedback after it adopts another inbound turn. */
export async function refreshReplyOperationTyping(operation, options) {
    const typing = typingByReplyOperation.get(operation);
    if (!typing || operation.result || (!options.startIfIdle && !typing.isActive())) {
        return;
    }
    await typing.startTypingLoop();
}
