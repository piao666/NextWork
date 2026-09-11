/**
 * Reconciles orphaned trailing user prompts before provider submission.
 */
import { mergeOrphanedTrailingUserPrompt } from "./attempt-prompt-helpers.js";
/** Strategy used by embedded attempts. */
const DEFAULT_MESSAGE_MERGE_STRATEGY_ID = "orphan-trailing-user-prompt";
const defaultMessageMergeStrategy = {
    id: DEFAULT_MESSAGE_MERGE_STRATEGY_ID,
    mergeOrphanedTrailingUserPrompt,
};
/** Returns the transcript merge strategy used by embedded attempts. */
export function resolveMessageMergeStrategy() {
    return defaultMessageMergeStrategy;
}
