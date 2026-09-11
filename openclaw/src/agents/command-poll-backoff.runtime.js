/**
 * Runtime seam for command poll backoff cleanup.
 */
import { pruneStaleCommandPollsCore as pruneStaleCommandPollsImpl } from "./command-poll-backoff.js";
/** Prune stale command polls using the production backoff implementation. */
export function pruneStaleCommandPolls(...args) {
    return pruneStaleCommandPollsImpl(...args);
}
