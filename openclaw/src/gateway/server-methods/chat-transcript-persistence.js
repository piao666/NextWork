// Transcript persistence and source-reply rewrites shared by chat send and abort.
import { asOptionalRecord as transcriptEventRecord } from "@openclaw/normalization-core/record-coerce";
import { findTranscriptEvent, loadTranscriptEventRowsAfterSeqSync, patchSessionEntryCore, publishTranscriptUpdate, readSessionTranscriptWatermark, rewriteTranscriptEventRowsExact, withTranscriptWriteLock, } from "../../config/sessions/session-accessor.js";
import { applyAssistantDeliveryDirectives } from "../../config/sessions/transcript-assistant-delivery.js";
import { resolveMirroredTranscriptText } from "../../config/sessions/transcript-mirror.js";
import { normalizeMediaReferenceForComparison } from "../../media/media-reference-comparison.js";
import { splitMediaFromOutput } from "../../media/parse.js";
import { sanitizeAssistantDisplayText, } from "./chat-assistant-content.js";
import { appendInjectedAssistantMessageToTranscript, } from "./chat-transcript-inject.js";
export function assistantTranscriptScope(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey || !params.sessionId.trim()) {
        return null;
    }
    return {
        sessionKey,
        sessionId: params.sessionId,
        ...(params.storePath ? { storePath: params.storePath } : {}),
        ...(params.agentId ? { agentId: params.agentId } : {}),
    };
}
function transcriptEventId(event) {
    const id = transcriptEventRecord(event)?.id;
    return typeof id === "string" && id.trim().length > 0 ? id : undefined;
}
function transcriptEventMessage(event) {
    return transcriptEventRecord(transcriptEventRecord(event)?.message);
}
function findAssistantTranscriptMessageByIdempotencyKeyInEvents(events, idempotencyKey) {
    const trimmedIdempotencyKey = idempotencyKey.trim();
    if (!trimmedIdempotencyKey) {
        return null;
    }
    const target = events.toReversed().find((event) => {
        const message = transcriptEventMessage(event);
        return message?.role === "assistant" && message.idempotencyKey === trimmedIdempotencyKey;
    });
    const message = target ? transcriptEventMessage(target) : undefined;
    const messageId = target ? transcriptEventId(target) : undefined;
    if (!messageId || !message) {
        return null;
    }
    return { messageId, message };
}
function findAssistantTranscriptMessageByTurnIndexAndMediaInEvents(events, params) {
    const expectedMedia = new Set(params.mediaUrls
        .map((value) => normalizeMediaReferenceForComparison(value))
        .filter((value) => value.length > 0));
    if (expectedMedia.size === 0 ||
        !Number.isSafeInteger(params.assistantMessageIndex) ||
        params.assistantMessageIndex < 1) {
        return null;
    }
    const target = events.filter((event) => transcriptEventMessage(event)?.role === "assistant")[params.assistantMessageIndex - 1];
    const message = target ? transcriptEventMessage(target) : undefined;
    const messageId = target ? transcriptEventId(target) : undefined;
    const text = message ? extractAssistantTranscriptText(message) : undefined;
    if (!messageId || !message || !text) {
        return null;
    }
    const actualMedia = new Set((splitMediaFromOutput(text).mediaUrls ?? [])
        .map((value) => normalizeMediaReferenceForComparison(value))
        .filter((value) => value.length > 0));
    const exactMediaMatch = actualMedia.size === expectedMedia.size &&
        [...expectedMedia].every((value) => actualMedia.has(value));
    return exactMediaMatch ? { messageId, message } : null;
}
function mergeManagedMediaIntoAssistantContent(params) {
    const original = Array.isArray(params.message.content)
        ? params.message.content
        : [];
    const managedBlocks = params.replacement.filter((block) => block?.type !== "text");
    if (managedBlocks.length === 0) {
        return null;
    }
    let replaced = false;
    const merged = [];
    for (const block of original) {
        if (block?.type !== "text" || typeof block.text !== "string") {
            merged.push(block);
            continue;
        }
        const split = splitMediaFromOutput(block.text);
        const visibleText = sanitizeAssistantDisplayText(split.text, {
            preserveBoundaries: true,
        });
        if (visibleText) {
            const { textSignature: _textSignature, ...rest } = block;
            merged.push({
                ...rest,
                text: visibleText,
            });
        }
        if (split.mediaUrls?.length && !replaced) {
            merged.push(...managedBlocks);
            replaced = true;
        }
    }
    return replaced ? merged : null;
}
function findSourceReplyTranscriptMirrorByIdempotencyKeyInEvents(events, idempotencyKey) {
    const found = findAssistantTranscriptMessageByIdempotencyKeyInEvents(events, idempotencyKey);
    if (found?.message.provider !== "openclaw" || found.message.model !== "delivery-mirror") {
        return null;
    }
    return found;
}
function extractAssistantTranscriptText(message) {
    const content = message.content;
    if (!Array.isArray(content)) {
        return undefined;
    }
    const text = content
        .map((block) => block &&
        typeof block === "object" &&
        block.type === "text" &&
        typeof block.text === "string"
        ? (block.text.trim() ?? "")
        : "")
        .filter(Boolean)
        .join("\n")
        .trim();
    return text || undefined;
}
function findSourceReplyTranscriptMirrorByMetadataInEvents(params) {
    const byIdempotencyKey = findSourceReplyTranscriptMirrorByIdempotencyKeyInEvents(params.events, params.idempotencyKey);
    if (byIdempotencyKey) {
        return byIdempotencyKey;
    }
    const expectedText = resolveMirroredTranscriptText({
        text: params.metadata?.text,
        mediaUrls: params.metadata?.mediaUrls,
    });
    if (!expectedText) {
        return null;
    }
    const target = params.events.toReversed().find((event) => {
        const message = transcriptEventMessage(event);
        return (typeof transcriptEventId(event) === "string" &&
            message?.role === "assistant" &&
            message.provider === "openclaw" &&
            message.model === "delivery-mirror" &&
            extractAssistantTranscriptText(message) === expectedText);
    });
    const message = target ? transcriptEventMessage(target) : undefined;
    const messageId = target ? transcriptEventId(target) : undefined;
    if (!messageId || !message) {
        return null;
    }
    return { messageId, message };
}
async function transcriptExists(scope) {
    const sessionId = scope.sessionId;
    if (!sessionId) {
        return false;
    }
    // Existence probe: the newest-first matcher returns on the first record, so
    // this reads one transcript line instead of materializing the whole file.
    const found = await findTranscriptEvent({ ...scope, sessionId }, () => true).catch(() => undefined);
    return found !== undefined;
}
export async function appendAssistantTranscriptMessage(params) {
    const scope = assistantTranscriptScope(params);
    if (!scope) {
        return { ok: false, error: "transcript identity not resolved" };
    }
    if (!params.createIfMissing && !(await transcriptExists(scope))) {
        return { ok: false, error: "transcript not found" };
    }
    const appended = await appendInjectedAssistantMessageToTranscript({
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        storePath: params.storePath,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        message: params.message,
        label: params.label,
        content: params.content,
        idempotencyKey: params.idempotencyKey,
        abortMeta: params.abortMeta,
        ttsSupplement: params.ttsSupplement,
        config: params.cfg,
    });
    return appended;
}
async function touchAssistantTranscriptSessionEntry(scope) {
    if (!scope.storePath || !scope.sessionKey || !scope.sessionId) {
        return;
    }
    const transcriptMarkerUpdatedAt = Date.now();
    await patchSessionEntryCore({
        storePath: scope.storePath,
        sessionKey: scope.sessionKey,
        ...(scope.agentId ? { agentId: scope.agentId } : {}),
    }, (current) => current.sessionId === scope.sessionId ? { updatedAt: transcriptMarkerUpdatedAt } : null, {
        skipMaintenance: true,
    });
}
export async function rewriteSourceReplyTranscriptMirrors(params) {
    if (params.requests.length === 0 || params.candidates.length === 0) {
        return [];
    }
    return await withTranscriptWriteLock(params.scope, async (transcript) => {
        const events = await transcript.readEvents();
        const allowedSourceReplyMirrorIds = new Set();
        for (const candidate of params.candidates) {
            const target = findSourceReplyTranscriptMirrorByMetadataInEvents({
                events,
                idempotencyKey: candidate.idempotencyKey,
                metadata: candidate.metadata,
            });
            if (target) {
                allowedSourceReplyMirrorIds.add(target.messageId);
            }
        }
        const rewriteTargets = [];
        for (const request of params.requests) {
            const target = findSourceReplyTranscriptMirrorByMetadataInEvents({
                events,
                idempotencyKey: request.idempotencyKey,
                metadata: request.metadata,
            });
            if (target) {
                rewriteTargets.push({ request, ...target });
            }
        }
        if (rewriteTargets.length === 0) {
            return [];
        }
        const rewriteTargetIds = new Set(rewriteTargets.map((target) => target.messageId));
        const firstRewriteEntryIndex = events.findIndex((event) => {
            const id = transcriptEventId(event);
            return id ? rewriteTargetIds.has(id) : false;
        });
        const canRewriteSourceReplyMirrors = firstRewriteEntryIndex >= 0 &&
            events.slice(firstRewriteEntryIndex).every((event) => {
                const id = transcriptEventId(event);
                return !id || allowedSourceReplyMirrorIds.has(id);
            });
        if (!canRewriteSourceReplyMirrors) {
            return [];
        }
        const replacementsById = new Map(rewriteTargets.map((target) => [target.messageId, target]));
        const rewrittenEvents = events.map((event) => {
            const id = transcriptEventId(event);
            const replacement = id ? replacementsById.get(id) : undefined;
            if (!replacement) {
                return event;
            }
            const message = applyAssistantDeliveryDirectives({
                ...replacement.message,
                idempotencyKey: replacement.request.idempotencyKey,
                content: replacement.request.state.persistedContent.map((block) => Object.assign({}, block)),
            }, { managedMediaUrls: replacement.request.metadata?.mediaUrls });
            return Object.assign({}, event, {
                message,
            });
        });
        await transcript.replaceEvents(rewrittenEvents);
        return rewriteTargets.map((target) => ({
            messageId: target.messageId,
            request: target.request,
        }));
    });
}
export async function rewriteAssistantTranscriptMessageByIdempotencyKey(params) {
    const idempotencyKey = params.idempotencyKey.trim();
    if (!idempotencyKey || params.content.length === 0) {
        return null;
    }
    return await withTranscriptWriteLock(params.scope, async (transcript) => {
        const events = await transcript.readEvents();
        const target = findAssistantTranscriptMessageByIdempotencyKeyInEvents(events, idempotencyKey);
        if (!target) {
            return null;
        }
        const rewrittenEvents = events.map((event) => transcriptEventId(event) === target.messageId
            ? Object.assign({}, event, {
                message: applyAssistantDeliveryDirectives({
                    ...target.message,
                    content: params.content.map((block) => Object.assign({}, block)),
                }, { managedMediaUrls: params.managedMediaUrls }),
            })
            : event);
        await transcript.replaceEvents(rewrittenEvents);
        return { messageId: target.messageId };
    });
}
export async function rewriteAssistantTranscriptMessageByTurnIndexAndMedia(params) {
    if (params.content.length === 0 || params.mediaUrls.length === 0) {
        return null;
    }
    const currentWatermark = readSessionTranscriptWatermark(params.scope);
    const initialGenerationMaterialized = params.expectedGeneration === null && params.afterSeq === 0;
    if (currentWatermark.generation !== params.expectedGeneration && !initialGenerationMaterialized) {
        return null;
    }
    // The pre-dispatch SQLite sequence is the exact turn boundary; timestamps can collide.
    // Exact-row rewrites preserve that sequence while rotating the generation returned to callers.
    const currentTurnRows = loadTranscriptEventRowsAfterSeqSync(params.scope, params.afterSeq);
    const target = findAssistantTranscriptMessageByTurnIndexAndMediaInEvents(currentTurnRows.map((row) => row.event), params);
    if (!target) {
        return null;
    }
    const targetRow = currentTurnRows.find((row) => transcriptEventId(row.event) === target.messageId);
    if (!targetRow) {
        return null;
    }
    const mergedContent = mergeManagedMediaIntoAssistantContent({
        message: target.message,
        replacement: params.content,
    });
    if (!mergedContent) {
        return null;
    }
    const rewrittenMessage = applyAssistantDeliveryDirectives({
        ...target.message,
        content: mergedContent,
    }, { managedMediaUrls: params.mediaUrls });
    const rewrittenEvent = Object.assign({}, targetRow.event, {
        message: rewrittenMessage,
    });
    const rewritten = await rewriteTranscriptEventRowsExact(params.scope, {
        allowInitialGenerationMaterialization: initialGenerationMaterialized,
        expectedGeneration: params.expectedGeneration,
        rows: [
            {
                event: rewrittenEvent,
                expectedEventJson: JSON.stringify(targetRow.event),
                seq: targetRow.seq,
            },
        ],
    });
    return rewritten ? { generation: rewritten.generation, messageId: target.messageId } : null;
}
export async function publishAssistantTranscriptRewrite(params) {
    if (params.rewritten.length === 0) {
        return;
    }
    await touchAssistantTranscriptSessionEntry(params.scope);
    await publishTranscriptUpdate(params.scope, {
        messageId: params.rewritten.at(-1)?.messageId,
    });
}
