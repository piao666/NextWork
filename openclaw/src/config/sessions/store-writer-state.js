// Shared session-store writer queue state and test-only drains.
import { clearStoreWriterQueuesForTest, drainStoreWriterQueuesForTest, } from "../../shared/store-writer-queue.js";
import { clearSessionSkillPromptRefCache } from "./skill-prompt-blobs.js";
export const WRITER_QUEUES = new Map();
// State-dir teardown drains this owner before closing SQLite handles. Keeping
// the queue here prevents late session writes from recreating removed fixtures.
export const SQLITE_SESSION_WRITER_QUEUES = new Map();
/** Clears session writer queues and prompt-blob caches for tests. */
export function clearSessionStoreCacheForTest() {
    clearSessionSkillPromptRefCache();
    clearStoreWriterQueuesForTest(WRITER_QUEUES, "session store queue cleared for test");
    clearStoreWriterQueuesForTest(SQLITE_SESSION_WRITER_QUEUES, "SQLite session store queue cleared for test");
}
export async function drainSessionStoreWriterQueuesForTest() {
    await Promise.all([
        drainStoreWriterQueuesForTest(WRITER_QUEUES, "session store queue cleared for test"),
        drainStoreWriterQueuesForTest(SQLITE_SESSION_WRITER_QUEUES, "SQLite session store queue cleared for test"),
    ]);
}
