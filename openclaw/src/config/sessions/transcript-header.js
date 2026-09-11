// Transcript headers record session identity and version as the first JSONL entry.
import { randomUUID } from "node:crypto";
import { CURRENT_SESSION_VERSION } from "./version.js";
/** Creates a session transcript header entry with current version metadata. */
export function createSessionTranscriptHeader(params = {}) {
    return {
        type: "session",
        version: CURRENT_SESSION_VERSION,
        id: params.sessionId ?? randomUUID(),
        timestamp: params.timestamp ?? new Date().toISOString(),
        cwd: params.cwd ?? process.cwd(),
        ...(params.parentSession ? { parentSession: params.parentSession } : {}),
    };
}
