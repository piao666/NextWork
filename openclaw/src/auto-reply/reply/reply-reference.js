/** Plans reply/thread references for multi-payload channel sends. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
/** Returns true for modes that use a reply reference only before the first send. */
export function isSingleUseReplyToMode(mode) {
    return mode === "first" || mode === "batched";
}
/** Creates a planner that tracks whether a reply reference has already been consumed. */
export function createReplyReferencePlanner(options) {
    let hasReplied = options.hasReplied ?? false;
    const allowReference = options.allowReference !== false;
    const existingId = normalizeOptionalString(options.existingId);
    const startId = normalizeOptionalString(options.startId);
    const resolve = () => {
        if (!allowReference) {
            return undefined;
        }
        if (options.replyToMode === "off") {
            return undefined;
        }
        const id = existingId ?? startId;
        if (!id) {
            return undefined;
        }
        if (options.replyToMode === "all") {
            return id;
        }
        if (isSingleUseReplyToMode(options.replyToMode) && hasReplied) {
            return undefined;
        }
        return id;
    };
    const use = () => {
        const id = resolve();
        if (!id) {
            return undefined;
        }
        hasReplied = true;
        return id;
    };
    const markSent = () => {
        hasReplied = true;
    };
    return {
        peek: resolve,
        use,
        markSent,
        hasReplied: () => hasReplied,
    };
}
