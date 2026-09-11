import { stripStaleAssistantUsageBeforeLatestCompaction } from "./compaction-usage.js";
import { stripStaleThinkingSignaturesForCompactionReplay } from "./thinking-signatures.js";
/** Keep every transcript rebuild safe for the next provider request. */
export function sanitizeCompactionReplayMessages(messages) {
    return stripStaleThinkingSignaturesForCompactionReplay(stripStaleAssistantUsageBeforeLatestCompaction(messages));
}
