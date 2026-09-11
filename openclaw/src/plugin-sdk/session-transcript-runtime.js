import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { readNonBlankString as readNonEmptyString } from "@openclaw/normalization-core/string-coerce";
import { redactTranscriptMessage } from "../agents/transcript-redact.js";
import { appendTranscriptMessage, appendTranscriptMessages, isSessionTranscriptProjectionUnavailableError, loadSessionEntry, loadTranscriptEvents, publishTranscriptUpdate, persistSessionTranscriptTurn, readTranscriptRawDelta, readSessionTranscriptVisibleMessageDeltaCore as readVisibleMessageDelta, readLatestTranscriptAssistantText, resolveSessionTranscriptRuntimeTarget, withTranscriptWriteLock, } from "../config/sessions/session-accessor.js";
import { resolveMirroredTranscriptText } from "../config/sessions/transcript-mirror.js";
import { selectVisibleTranscriptEventEntries, selectVisibleTranscriptEvents, } from "../config/sessions/transcript-visible-events.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { extractAssistantPhaseText } from "../shared/chat-message-content.js";
import { withProjectedSessionTranscriptWriteLock } from "./session-transcript-lock-runtime.js";
import { formatSessionTranscriptMemoryHitKey, parseSessionTranscriptMemoryHitKey, resolveSessionTranscriptMemoryHitKeyToSessionKeys, } from "./session-transcript-memory-hit.js";
export { hasPromptImageInput } from "../media/prompt-image-input.js";
export { formatSessionTranscriptMemoryHitKey, parseSessionTranscriptMemoryHitKey, resolveSessionTranscriptMemoryHitKeyToSessionKeys, };
/**
 * Resolves the public identity for a transcript without returning its file path.
 */
export async function resolveSessionTranscriptIdentity(params) {
    const target = await resolveSessionTranscriptRuntimeTarget(params);
    const agentId = normalizeAgentId(target.agentId);
    return {
        agentId,
        memoryKey: formatSessionTranscriptMemoryHitKey({ agentId, sessionId: target.sessionId }),
        sessionId: target.sessionId,
        sessionKey: target.sessionKey,
    };
}
/**
 * Resolves the public target for transcript operations without exposing the
 * current storage path as identity.
 */
export async function resolveSessionTranscriptTarget(params) {
    const target = await resolveSessionTranscriptRuntimeTarget(params);
    return projectPublicTarget({
        ...target,
        targetKind: "runtime-session",
    });
}
/**
 * Reads transcript events by public session identity instead of file path.
 */
export async function readSessionTranscriptEvents(params) {
    return await loadTranscriptEvents(params);
}
/** Reads one bounded raw page; the opaque cursor survives append and resets after replacement. */
export async function readSessionTranscriptRawDelta(params) {
    const { cursor, maxBytes, maxEvents, ...target } = params;
    return readTranscriptRawDelta(target, {
        ...(cursor !== undefined ? { cursor } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(maxEvents !== undefined ? { maxEvents } : {}),
    });
}
/** Reads one bounded active-path page that resumes appends and resets after discontinuities. */
export async function readSessionTranscriptVisibleMessageDelta(params) {
    const { cursor, maxBytes, maxMessages, ...target } = params;
    let result;
    try {
        result = readVisibleMessageDelta(target, {
            ...(cursor !== undefined ? { cursor } : {}),
            ...(maxBytes !== undefined ? { maxBytes } : {}),
            ...(maxMessages !== undefined ? { maxMessages } : {}),
        });
    }
    catch (error) {
        if (isSessionTranscriptProjectionUnavailableError(error)) {
            return { kind: "unavailable", reason: "projection_rebuilding" };
        }
        throw error;
    }
    if (result.kind !== "page") {
        return result;
    }
    const { events, ...page } = result;
    return {
        ...page,
        entries: events.flatMap((entry) => projectVisibleMessageEntry({
            event: entry.event,
            parentId: entry.parentId,
            seq: entry.seq,
        })),
    };
}
/**
 * Reads visible transcript message entries by scoped identity.
 *
 * This is a branch-safe message projection over the current full transcript
 * read. `seq` is ordered read metadata, not a resumable cursor.
 */
export async function readVisibleSessionTranscriptMessageEntries(params) {
    return selectVisibleTranscriptEventEntries(await loadTranscriptEvents(params)).flatMap(projectVisibleMessageEntry);
}
/**
 * Reads the latest visible assistant text by scoped identity.
 */
export async function readLatestAssistantTextByIdentity(params) {
    return readLatestTranscriptAssistantText(params);
}
/**
 * Appends a delivery-mirror assistant message through the SQLite transcript accessor.
 */
export async function appendAssistantMirrorMessageByIdentity(params) {
    const text = resolveMirroredTranscriptText({
        ...(params.mediaUrls !== undefined ? { mediaUrls: params.mediaUrls } : {}),
        ...(params.text !== undefined ? { text: params.text } : {}),
    });
    if (!text) {
        return { ok: false, reason: "empty message" };
    }
    const message = createAssistantMirrorMessage({
        ...(params.deliveryMirror !== undefined ? { deliveryMirror: params.deliveryMirror } : {}),
        ...(params.idempotencyKey !== undefined ? { idempotencyKey: params.idempotencyKey } : {}),
        text,
    });
    return await withTranscriptWriteLock(params, async (locked) => {
        const currentEntry = loadSessionEntry(params);
        if (!currentEntry?.sessionId) {
            return { ok: false, reason: "missing active session", code: "blocked" };
        }
        if (params.sessionId && currentEntry.sessionId !== params.sessionId) {
            return { ok: false, reason: "session changed", code: "session-rebound" };
        }
        const scope = {
            ...params,
            sessionId: currentEntry.sessionId,
        };
        const target = await resolveSessionTranscriptRuntimeTarget(scope);
        const latestEquivalentAssistantId = !params.idempotencyKey && isDeliveryMirrorAssistantMessage(message)
            ? findLatestEquivalentAssistantMessageId(selectVisibleTranscriptEvents(await locked.readEvents()), message, params.config)
            : undefined;
        if (latestEquivalentAssistantId) {
            return {
                ok: true,
                messageId: latestEquivalentAssistantId,
            };
        }
        const appendResult = await locked.appendMessage({
            ...(params.config !== undefined ? { config: params.config } : {}),
            ...(params.idempotencyKey ? { idempotencyLookup: "scan" } : {}),
            message,
        });
        if (!appendResult) {
            return { ok: false, reason: "message skipped", code: "blocked" };
        }
        if (params.updateMode !== "none" && appendResult.appended) {
            await publishTranscriptUpdate(scope, {
                agentId: target.agentId,
                messageId: appendResult.messageId,
                sessionKey: target.sessionKey,
                target: {
                    agentId: target.agentId,
                    sessionId: target.sessionId,
                    sessionKey: target.sessionKey,
                },
            });
        }
        return {
            ok: true,
            messageId: appendResult.messageId,
        };
    });
}
/**
 * Appends an already-canonical transcript message by scoped transcript target.
 * Media-bearing user turns use ordered `message.__openclaw.media` facts; this
 * low-level API does not infer deprecated top-level Media* projections.
 */
export async function appendSessionTranscriptMessageByIdentity(params) {
    return await appendTranscriptMessage(params, params);
}
/** Appends one message while preserving distinct suppression and session-rebind outcomes. */
export async function appendSessionTranscriptMessageByIdentityStrict(params) {
    const expectedSessionId = params.sessionId?.trim();
    if (!expectedSessionId) {
        throw new Error("Cannot strictly append a transcript message without an exact session id");
    }
    const turn = await persistSessionTranscriptTurn(params, {
        ...(params.config ? { config: params.config } : {}),
        ...(params.cwd ? { cwd: params.cwd } : {}),
        expectedSessionId,
        messages: [
            {
                ...(params.eventId !== undefined ? { eventId: params.eventId } : {}),
                ...(params.idempotencyLookup !== undefined
                    ? { idempotencyLookup: params.idempotencyLookup }
                    : {}),
                message: params.message,
                ...(params.now !== undefined ? { now: params.now } : {}),
                ...(params.parentId !== undefined ? { parentId: params.parentId } : {}),
                ...(params.prepareMessageAfterIdempotencyCheck
                    ? {
                        prepareMessageAfterIdempotencyCheck: (message) => params.prepareMessageAfterIdempotencyCheck?.(message),
                    }
                    : {}),
                ...(params.useRawWhenLinear !== undefined
                    ? { useRawWhenLinear: params.useRawWhenLinear }
                    : {}),
            },
        ],
        updateMode: "none",
    });
    if (turn.rejectedReason) {
        return { kind: "rejected", reason: turn.rejectedReason };
    }
    const result = turn.messages[0];
    return result ? { kind: "result", result } : { kind: "suppressed" };
}
/**
 * Atomically appends one ordered, already-hooked message group. Preparation and
 * redaction finish before SQLite begins; this is the canonical future harness seam.
 */
export async function appendSessionTranscriptMessagesByIdentity(params) {
    return await appendTranscriptMessages(params, params);
}
/**
 * Publishes a transcript update by scoped transcript target.
 */
export async function publishSessionTranscriptUpdateByIdentity(params) {
    const target = await resolveSessionTranscriptRuntimeTarget(params);
    await publishTranscriptUpdate({
        ...params,
        sessionId: target.sessionId,
        sessionKey: target.sessionKey,
    }, {
        ...params.update,
        agentId: target.agentId,
        sessionKey: target.sessionKey,
        target: {
            agentId: target.agentId,
            sessionId: target.sessionId,
            sessionKey: target.sessionKey,
        },
    });
}
/**
 * Runs transcript work under the write lock for the resolved scoped target.
 */
export async function withSessionTranscriptWriteLock(params, run) {
    return await withProjectedSessionTranscriptWriteLock(params, run, (context) => context);
}
function createAssistantMirrorMessage(params) {
    return {
        role: "assistant",
        content: [{ type: "text", text: params.text }],
        api: "openai-responses",
        provider: "openclaw",
        model: "delivery-mirror",
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
        ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
        ...(params.deliveryMirror ? { openclawDeliveryMirror: params.deliveryMirror } : {}),
    };
}
function findLatestEquivalentAssistantMessageId(events, message, config) {
    const expectedText = extractAssistantMirrorComparableText(message, config);
    if (!expectedText) {
        return undefined;
    }
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (!event || typeof event !== "object") {
            continue;
        }
        const record = event;
        const candidate = record.message;
        if (!candidate) {
            continue;
        }
        if (candidate.role !== "assistant") {
            return undefined;
        }
        return extractAssistantMirrorComparableText(candidate, config) === expectedText &&
            typeof record.id === "string" &&
            record.id
            ? record.id
            : undefined;
    }
    return undefined;
}
function extractAssistantMirrorComparableText(message, config) {
    const redacted = redactTranscriptMessage(message, config);
    return extractAssistantPhaseText(redacted)?.trim() || undefined;
}
function isDeliveryMirrorAssistantMessage(message) {
    return message.provider === "openclaw" && message.model === "delivery-mirror";
}
function isAgentMessageRecord(value) {
    return isRecord(value) && readNonEmptyString(value.role) !== undefined;
}
function projectVisibleMessageEntry(entry) {
    const event = entry.event;
    if (!isRecord(event) || event.type !== "message") {
        return [];
    }
    const entryId = readNonEmptyString(event.id);
    const message = event.message;
    if (!entryId || !isAgentMessageRecord(message)) {
        return [];
    }
    const createdAt = readNonEmptyString(event.timestamp);
    const idempotencyKey = readNonEmptyString(message.idempotencyKey);
    return [
        {
            entryId,
            parentId: entry.parentId,
            seq: entry.seq,
            message,
            role: message.role,
            ...(createdAt ? { createdAt } : {}),
            ...(idempotencyKey ? { idempotencyKey } : {}),
        },
    ];
}
function projectPublicTarget(target) {
    const agentId = normalizeAgentId(target.agentId);
    return {
        agentId,
        memoryKey: formatSessionTranscriptMemoryHitKey({ agentId, sessionId: target.sessionId }),
        sessionId: target.sessionId,
        sessionKey: target.sessionKey,
        targetKind: target.targetKind,
    };
}
