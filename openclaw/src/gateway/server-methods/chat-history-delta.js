import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { composeTranscriptDisplay } from "../../chat/transcript-display-position.js";
import { readTranscriptDisplayDelta, } from "../../config/sessions/session-accessor.sqlite-history-events.js";
import { projectSessionMessagePayload, } from "../session-transcript-message.js";
const CHAT_HISTORY_DELTA_MAX_EVENTS = 200;
const CHAT_HISTORY_DELTA_MAX_BYTES = 1000000;
function readMessageEvent(event) {
    const record = asOptionalRecord(event);
    if (!record) {
        return undefined;
    }
    if (record.message === undefined) {
        return undefined;
    }
    return {
        message: record.message,
        ...(typeof record.id === "string" && record.id ? { messageId: record.id } : {}),
    };
}
function containsTranscriptDiscontinuity(result) {
    return result.events.some((row) => {
        const event = asOptionalRecord(row.event);
        if (!event) {
            return false;
        }
        const type = event.type;
        return type === "reset" || type === "compaction";
    });
}
export function readChatHistoryDelta(params) {
    const result = readTranscriptDisplayDelta(params.scope, {
        cursor: params.cursor,
        maxBytes: CHAT_HISTORY_DELTA_MAX_BYTES,
        maxEvents: CHAT_HISTORY_DELTA_MAX_EVENTS,
    });
    if (result.kind !== "page" || result.hasMore || containsTranscriptDiscontinuity(result)) {
        return { kind: "reset" };
    }
    let projectionState = {
        streamErrorFallbackPending: false,
        turnBoundaryPending: false,
    };
    const messages = [];
    for (const row of result.events) {
        const event = readMessageEvent(row.event);
        if (!event || row.messageSeq === undefined) {
            continue;
        }
        const projected = projectSessionMessagePayload({
            agentId: params.agentId,
            message: event.message,
            ...(event.messageId ? { messageId: event.messageId } : {}),
            messageSeq: row.messageSeq,
            transcriptPosition: row.displayPosition,
            projectionState,
            sessionKey: params.sessionKey,
            sessionSnapshot: params.sessionSnapshot,
        });
        projectionState = projected.projectionState;
        if (projected.payload) {
            messages.push(projected.payload);
        }
    }
    if (Buffer.byteLength(JSON.stringify(messages), "utf8") > CHAT_HISTORY_DELTA_MAX_BYTES) {
        return { kind: "reset" };
    }
    return {
        activeLeafEntryId: result.activeLeafEntryId,
        deltaCursor: result.cursor,
        kind: "delta",
        messages: composeTranscriptDisplay(messages, (envelope) => envelope.message),
    };
}
