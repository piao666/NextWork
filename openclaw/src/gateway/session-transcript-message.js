import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { projectChatDisplayMessage, projectChatDisplayMessagesWithState, } from "./chat-display-projection.js";
import { resolveCurrentUserProfileDisplay } from "./current-user-profile-display.js";
/** Attach OpenClaw metadata to a transcript message without dropping existing metadata. */
export function attachOpenClawTranscriptMeta(message, meta) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
        return message;
    }
    const record = message;
    const existing = record["__openclaw"] &&
        typeof record["__openclaw"] === "object" &&
        !Array.isArray(record["__openclaw"])
        ? record["__openclaw"]
        : {};
    return {
        ...record,
        __openclaw: {
            ...existing,
            ...meta,
        },
    };
}
function readTranscriptMessageIdempotencyKey(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
        return undefined;
    }
    const value = message.idempotencyKey;
    return typeof value === "string" && value.trim() ? value : undefined;
}
function readTranscriptMessageSenderIsOwner(message) {
    const openclaw = asOptionalRecord(asOptionalRecord(message)?.["__openclaw"]);
    const value = openclaw?.senderIsOwner;
    return typeof value === "boolean" ? value : undefined;
}
/** Project one transcript message into the exact payload emitted as session.message. */
export function projectSessionMessagePayload(params) {
    const idempotencyKey = readTranscriptMessageIdempotencyKey(params.message);
    const senderIsOwner = readTranscriptMessageSenderIsOwner(params.message);
    const rawMessage = attachOpenClawTranscriptMeta(params.message, {
        // Placement comes from the selected reader snapshot, never persisted/imported metadata.
        transcriptPosition: params.transcriptPosition,
        ...(params.messageId ? { id: params.messageId } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(params.messageSeq !== undefined ? { seq: params.messageSeq } : {}),
    });
    const projected = params.projectionState
        ? projectChatDisplayMessagesWithState([rawMessage], {
            resolveCurrentUserProfileDisplay,
            streamErrorFallbackPending: params.projectionState.streamErrorFallbackPending,
            turnBoundaryPending: params.projectionState.turnBoundaryPending,
        })
        : {
            messages: [projectChatDisplayMessage(rawMessage, { resolveCurrentUserProfileDisplay })],
            streamErrorFallbackPending: false,
            turnBoundaryPending: false,
        };
    const projectionState = {
        streamErrorFallbackPending: projected.streamErrorFallbackPending,
        turnBoundaryPending: projected.turnBoundaryPending,
    };
    const message = projected.messages[0];
    if (!message) {
        return { projectionState };
    }
    return {
        payload: {
            sessionKey: params.sessionKey,
            ...(senderIsOwner === undefined ? {} : { senderIsOwner }),
            ...(params.agentId ? { agentId: params.agentId } : {}),
            message,
            ...(params.messageId ? { messageId: params.messageId } : {}),
            ...(params.messageSeq !== undefined ? { messageSeq: params.messageSeq } : {}),
            ...params.sessionSnapshot,
            ...(params.runId ? { runId: params.runId } : {}),
        },
        projectionState,
    };
}
/** Project one stored transcript entry onto the client-visible chat history shape. */
export function projectTranscriptEntryMessage(entry, seq, transcriptPosition) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return null;
    }
    const record = entry;
    if (record.message) {
        const recordTimestampMs = typeof record.timestamp === "string"
            ? Date.parse(record.timestamp)
            : typeof record.timestamp === "number"
                ? record.timestamp
                : Number.NaN;
        const idempotencyKey = readTranscriptMessageIdempotencyKey(record.message);
        return attachOpenClawTranscriptMeta(record.message, {
            ...(typeof record.id === "string" ? { id: record.id } : {}),
            ...(idempotencyKey ? { idempotencyKey } : {}),
            ...(Number.isFinite(recordTimestampMs) ? { recordTimestampMs } : {}),
            transcriptPosition,
            seq,
        });
    }
    if (record.type !== "compaction" && record.type !== "reset") {
        return null;
    }
    const kind = record.type;
    const parsedTimestamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
    return {
        role: "system",
        content: [{ type: "text", text: kind === "compaction" ? "Compaction" : "Reset" }],
        timestamp: Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now(),
        __openclaw: {
            kind,
            id: typeof record.id === "string" ? record.id : undefined,
            transcriptPosition,
            seq,
        },
    };
}
