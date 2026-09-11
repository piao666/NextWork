/**
 * Session tree manager backed by an explicit SQLite transcript identity.
 *
 * The public facade lives here; codec, storage, persistence, and branching
 * behavior are split into focused internal modules.
 */
import { appendTranscriptMessageSync, loadTranscriptEventsSync, } from "../../config/sessions/session-accessor.js";
import { readSessionTranscriptBoundedActiveContextCore } from "../../config/sessions/session-accessor.sqlite-active-context.js";
import { CURRENT_SESSION_VERSION } from "../../config/sessions/version.js";
import { SessionManagerBranching } from "./session-manager-branching.js";
export { CURRENT_SESSION_VERSION };
export { buildSessionContext, getLatestCompactionEntry, migrateSessionEntries, normalizeLoadedFileEntry, parseSessionEntries, } from "./session-manager-codec.js";
export class SessionManager extends SessionManagerBranching {
    constructor(cwd, persistenceTarget, loadedEntries, boundedContext) {
        super(cwd, persistenceTarget, loadedEntries, boundedContext);
    }
    /** Makes pending append-oriented persistence durable without rewriting committed entries. */
    flushPendingPersistence() {
        super.flushPendingPersistence();
    }
    // Worker rollback instrumentation wraps the method on this public prototype.
    appendMessage(message, options) {
        return super.appendMessage(message, options);
    }
    appendMessageWithTranscriptAnchor(message, options) {
        return super.appendMessageWithTranscriptAnchor(message, options);
    }
    static open(target, cwdOverride, contextLimits) {
        if (contextLimits) {
            return SessionManager.openBounded(target, {
                ...contextLimits,
                ...(cwdOverride !== undefined ? { cwd: cwdOverride } : {}),
            });
        }
        const entries = loadTranscriptEventsSync(target);
        const header = entries.find((entry) => typeof entry === "object" && entry !== null && entry.type === "session");
        return new SessionManager(cwdOverride ?? header?.cwd ?? process.cwd(), target, entries);
    }
    /** Opens only the selected model-context tail while preserving the complete durable transcript. */
    static openBounded(target, options) {
        const { cwd, onTruncated, ...limits } = options;
        const context = readSessionTranscriptBoundedActiveContextCore(target, limits);
        if (context.truncated) {
            onTruncated?.();
        }
        // SAFETY: The accessor returns the same persisted transcript event union consumed by open().
        const entries = context.events;
        const header = entries.find((entry) => typeof entry === "object" && entry !== null && entry.type === "session");
        return new SessionManager(cwd ?? header?.cwd ?? process.cwd(), target, entries, {
            ...context,
            limits,
        });
    }
    /** Appends to the current transcript leaf without hydrating its history. */
    static appendMessageToTranscript(target, message, options) {
        const outcome = appendTranscriptMessageSync(target, {
            cwd: process.cwd(),
            message,
            ...(options?.config ? { config: options.config } : {}),
        });
        if (!outcome.ok) {
            throw new Error("Session transcript message was not persisted", { cause: outcome.error });
        }
        const result = outcome.value;
        if (!result) {
            throw new Error("Session transcript message was not persisted");
        }
        return result.messageId;
    }
    static inMemory(cwd = process.cwd()) {
        return new SessionManager(cwd);
    }
    static fromEntries(entries, cwdOverride) {
        const fileEntries = structuredClone(entries);
        const header = fileEntries.find((entry) => typeof entry === "object" && entry !== null && entry.type === "session");
        return new SessionManager(cwdOverride ?? header?.cwd ?? process.cwd(), undefined, fileEntries);
    }
}
