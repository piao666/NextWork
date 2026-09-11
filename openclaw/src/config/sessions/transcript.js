// Session transcript facade resolves transcript files, appends mirror messages, and reads tails.
import { resolveDefaultAgentId } from "../../agents/agent-scope.js";
import { redactTranscriptMessage } from "../../agents/transcript-redact.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { normalizeAgentId, parseAgentSessionKey, resolveAgentIdFromSessionKey, scopeLegacySessionKeyToAgent, } from "../../routing/session-key.js";
import { extractAssistantPhaseText, extractFirstTextBlock, } from "../../shared/chat-message-content.js";
import { CRON_DIRECT_DELIVERY_CONTEXT_KIND, OPENCLAW_DELIVERY_MIRROR_MODEL, OPENCLAW_TRANSCRIPT_ARTIFACT_API, OPENCLAW_TRANSCRIPT_ARTIFACT_PROVIDER, isTranscriptOnlyOpenClawAssistantMessage, } from "../../shared/transcript-only-openclaw-assistant.js";
import { parseSqliteSessionFileMarker, } from "./legacy-sqlite-marker.js";
import { resolveDefaultSessionStorePath, resolveSessionStorePathCore } from "./paths.js";
import { loadSessionEntryReadOnly, loadTranscriptEvents, isSessionTranscriptProjectionUnavailableError, persistSessionTranscriptTurn, readActiveTranscriptEntryAnchor, readLatestTranscriptAssistantText, readSessionTranscriptMessageEventPage, resolveSessionEntrySelection, updateSessionEntry, } from "./session-accessor.js";
import { applyBeforeMessageWriteToAssistant, } from "./transcript-assistant-message.js";
import { resolveMirroredTranscriptText } from "./transcript-mirror.js";
import { isWithinTranscriptWindow, normalizeRecentTranscriptLimit, normalizeTranscriptTimestamp, readPreferredUpstreamUserText, } from "./transcript-recent-window.js";
import { streamSessionTranscriptLinesReverse } from "./transcript-stream.js";
import { scanSessionTranscriptTree, selectSessionTranscriptTreePathNodes, } from "./transcript-tree.js";
class SessionTranscriptAgentScopeMismatchError extends Error {
    agentId;
    sessionKeyAgentId;
    code = "SESSION_TRANSCRIPT_AGENT_SCOPE_MISMATCH";
    constructor(agentId, sessionKeyAgentId) {
        super(`Session transcript agent scope mismatch: explicit agent "${agentId}" does not match session key agent "${sessionKeyAgentId}".`);
        this.agentId = agentId;
        this.sessionKeyAgentId = sessionKeyAgentId;
        this.name = "SessionTranscriptAgentScopeMismatchError";
    }
}
export { resolveSessionTranscriptFile } from "./transcript-file-resolve.js";
function parseAssistantTranscriptText(line, options) {
    const parsed = JSON.parse(line);
    const message = parsed.message;
    if (!message || message.role !== "assistant") {
        return undefined;
    }
    if (options?.excludeTranscriptOnlyOpenClawAssistant &&
        isTranscriptOnlyOpenClawAssistantMessage(message)) {
        return undefined;
    }
    const text = extractAssistantPhaseText(message)?.trim();
    if (!text) {
        return undefined;
    }
    return {
        ...(typeof parsed.id === "string" && parsed.id ? { id: parsed.id } : {}),
        text,
        ...(typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
            ? { timestamp: message.timestamp }
            : {}),
    };
}
function parseRecentConversationText(line, options = {}) {
    const parsed = JSON.parse(line);
    const message = parsed.message;
    if (!message ||
        (message.role !== "user" && message.role !== "assistant") ||
        (options.role && message.role !== options.role)) {
        return undefined;
    }
    const deliveryMirror = message.openclawDeliveryMirror;
    const includeCronDirectDeliveryContext = options.includeCronDirectDeliveryContext === true &&
        deliveryMirror !== null &&
        typeof deliveryMirror === "object" &&
        !Array.isArray(deliveryMirror) &&
        "kind" in deliveryMirror &&
        deliveryMirror.kind === CRON_DIRECT_DELIVERY_CONTEXT_KIND;
    if (message.role === "assistant" &&
        isTranscriptOnlyOpenClawAssistantMessage(message) &&
        !includeCronDirectDeliveryContext) {
        return undefined;
    }
    const upstreamUserText = options.preferUpstreamUserText && message.role === "user"
        ? readPreferredUpstreamUserText(message)
        : undefined;
    if (upstreamUserText === null) {
        return undefined;
    }
    const text = message.role === "assistant"
        ? extractAssistantPhaseText(message)
        : (upstreamUserText ?? extractFirstTextBlock(message)?.trim());
    if (!text) {
        return undefined;
    }
    const provenance = message.provenance && typeof message.provenance === "object"
        ? message.provenance
        : undefined;
    return {
        ...(typeof parsed.id === "string" && parsed.id ? { id: parsed.id } : {}),
        role: message.role,
        text,
        ...(normalizeTranscriptTimestamp(message.timestamp) !== undefined
            ? { timestamp: normalizeTranscriptTimestamp(message.timestamp) }
            : {}),
        ...(typeof provenance?.sourceChannel === "string" && provenance.sourceChannel.trim()
            ? { sourceChannel: provenance.sourceChannel.trim() }
            : {}),
    };
}
async function readRecentUserAssistantTextFromSqliteTranscript(scope, options = {}) {
    const limit = normalizeRecentTranscriptLimit(options.limit);
    const pageSize = 250;
    try {
        const readScope = {
            agentId: scope.agentId,
            sessionId: scope.sessionId,
            storePath: scope.storePath,
        };
        const recent = [];
        for (let offset = 0; recent.length < limit; offset += pageSize) {
            const page = readSessionTranscriptMessageEventPage(readScope, {
                maxMessages: pageSize,
                offset,
            });
            if (page.events.length === 0) {
                break;
            }
            for (const event of page.events.toReversed()) {
                const entry = parseRecentConversationText(JSON.stringify(event.event), options);
                if (entry && isWithinTranscriptWindow(entry.timestamp, options)) {
                    recent.push(entry);
                    if (recent.length >= limit) {
                        break;
                    }
                }
            }
        }
        return recent.toReversed();
    }
    catch (error) {
        if (isSessionTranscriptProjectionUnavailableError(error)) {
            return [];
        }
        throw error;
    }
}
function resolveSessionConversationTranscriptTarget(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        return {};
    }
    const explicitAgentId = params.agentId?.trim() ? normalizeAgentId(params.agentId) : undefined;
    const sessionKeyAgentId = parseAgentSessionKey(sessionKey)?.agentId;
    if (explicitAgentId &&
        sessionKeyAgentId &&
        explicitAgentId !== normalizeAgentId(sessionKeyAgentId)) {
        throw new SessionTranscriptAgentScopeMismatchError(explicitAgentId, sessionKeyAgentId);
    }
    const agentId = explicitAgentId ?? resolveAgentIdFromSessionKey(sessionKey);
    const scopedSessionKey = scopeLegacySessionKeyToAgent({ agentId, sessionKey }) ?? sessionKey;
    const storePath = params.storePath ?? resolveDefaultSessionStorePath(agentId);
    const entry = loadSessionEntryReadOnly({ agentId, sessionKey: scopedSessionKey, storePath });
    if (!entry?.sessionId) {
        return {};
    }
    return {
        sqliteScope: {
            agentId,
            sessionId: entry.sessionId,
            storePath,
        },
    };
}
export async function readRecentUserAssistantTextForSession(params) {
    const target = resolveSessionConversationTranscriptTarget(params);
    if (target.sqliteScope) {
        return await readRecentUserAssistantTextFromSqliteTranscript(target.sqliteScope, params);
    }
    return [];
}
export async function readLatestAssistantTextFromSessionTranscript(target) {
    if (target && typeof target === "object") {
        return readLatestTranscriptAssistantText(target);
    }
    const sessionFile = target;
    const sqliteMarker = parseSqliteSessionFileMarker(sessionFile);
    if (sqliteMarker) {
        return readLatestTranscriptAssistantText({
            agentId: sqliteMarker.agentId,
            sessionId: sqliteMarker.sessionId,
            storePath: sqliteMarker.storePath,
        });
    }
    if (!sessionFile?.trim()) {
        return undefined;
    }
    for await (const line of streamSessionTranscriptLinesReverse(sessionFile)) {
        try {
            const assistantText = parseAssistantTranscriptText(line, {
                excludeTranscriptOnlyOpenClawAssistant: true,
            });
            if (assistantText) {
                return assistantText;
            }
        }
        catch {
            continue;
        }
    }
    return undefined;
}
export async function appendAssistantMessageToSessionTranscript(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        return { ok: false, reason: "missing sessionKey" };
    }
    const mirrorText = params.content
        ? null
        : resolveMirroredTranscriptText({
            text: params.text,
            mediaUrls: params.mediaUrls,
        });
    const content = params.content ?? (mirrorText ? [{ type: "text", text: mirrorText }] : []);
    if (content.length === 0) {
        return { ok: false, reason: "empty text" };
    }
    return appendExactAssistantMessageToSessionTranscript({
        agentId: params.agentId,
        sessionKey,
        ...(params.expectedSessionId ? { expectedSessionId: params.expectedSessionId } : {}),
        ...(params.expectedLifecycleRevision !== undefined
            ? { expectedLifecycleRevision: params.expectedLifecycleRevision }
            : {}),
        ...(params.expectedWriterRunId ? { expectedWriterRunId: params.expectedWriterRunId } : {}),
        ...(params.expectedSessionState ? { expectedSessionState: params.expectedSessionState } : {}),
        ...(params.sessionLifecyclePatch
            ? { sessionLifecyclePatch: params.sessionLifecyclePatch }
            : {}),
        storePath: params.storePath,
        ...(params.eventId ? { eventId: params.eventId } : {}),
        ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
        ...(params.runId ? { runId: params.runId } : {}),
        updateMode: params.updateMode,
        onMessageCommitted: params.onMessageCommitted,
        config: params.config,
        ...(params.beforeMessageWrite ? { beforeMessageWrite: params.beforeMessageWrite } : {}),
        message: {
            role: "assistant",
            content,
            api: OPENCLAW_TRANSCRIPT_ARTIFACT_API,
            provider: OPENCLAW_TRANSCRIPT_ARTIFACT_PROVIDER,
            model: OPENCLAW_DELIVERY_MIRROR_MODEL,
            usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    total: 0,
                },
            },
            stopReason: "stop",
            timestamp: Date.now(),
            ...(params.deliveryMirror ? { openclawDeliveryMirror: params.deliveryMirror } : {}),
        },
    });
}
export async function appendExactAssistantMessageToSessionTranscript(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        return { ok: false, reason: "missing sessionKey" };
    }
    if (params.message.role !== "assistant") {
        return { ok: false, reason: "message role must be assistant" };
    }
    const explicitAgentId = params.agentId?.trim() || undefined;
    const sessionAgentId = parseAgentSessionKey(sessionKey)?.agentId;
    const transcriptAgentId = explicitAgentId ?? sessionAgentId;
    const configuredDefaultAgentId = !transcriptAgentId && params.config ? resolveDefaultAgentId(params.config) : undefined;
    const storeAgentId = transcriptAgentId ?? resolveAgentIdFromSessionKey(sessionKey, configuredDefaultAgentId);
    const storePath = params.storePath ??
        resolveSessionStorePathCore(params.config?.session?.store, { agentId: storeAgentId });
    const resolved = resolveSessionEntrySelection({
        ...(transcriptAgentId ? { agentId: transcriptAgentId } : {}),
        sessionKey,
        storePath,
    });
    const entry = resolved.existing;
    if (params.expectedSessionId && entry?.sessionId !== params.expectedSessionId) {
        return {
            ok: false,
            code: "session-rebound",
            reason: `session rebound for sessionKey: ${sessionKey}`,
        };
    }
    if (params.expectedLifecycleRevision !== undefined &&
        entry?.lifecycleRevision !== (params.expectedLifecycleRevision ?? undefined)) {
        return {
            ok: false,
            code: "session-rebound",
            reason: `session rebound for sessionKey: ${sessionKey}`,
        };
    }
    if (params.expectedWriterRunId !== undefined &&
        entry?.activeWriterRunId !== params.expectedWriterRunId) {
        return {
            ok: false,
            code: "session-rebound",
            reason: `session rebound for sessionKey: ${sessionKey}`,
        };
    }
    if (!entry?.sessionId) {
        return { ok: false, reason: `unknown sessionKey: ${sessionKey}` };
    }
    const appendToSession = async (currentEntry) => {
        const explicitIdempotencyKey = params.idempotencyKey ??
            params.message.idempotencyKey;
        const message = {
            ...params.message,
            ...(explicitIdempotencyKey ? { idempotencyKey: explicitIdempotencyKey } : {}),
        };
        const preparedUnkeyedMessage = !explicitIdempotencyKey && params.beforeMessageWrite
            ? applyBeforeMessageWriteToAssistant({
                message,
                beforeMessageWrite: params.beforeMessageWrite,
                agentId: transcriptAgentId,
                sessionKey: resolved.normalizedKey,
            })
            : message;
        if (!preparedUnkeyedMessage) {
            return {
                ok: false,
                code: "blocked",
                reason: "blocked by before_message_write",
            };
        }
        const identifiedDeliveryMirror = Boolean(explicitIdempotencyKey) && isIdentifiedDeliveryMirror(params.message);
        const target = {
            ...(transcriptAgentId ? { agentId: transcriptAgentId } : {}),
            sessionId: currentEntry.sessionId,
            sessionKey: resolved.normalizedKey,
            storePath,
        };
        let latestEquivalentAssistantId;
        // Identified delivery mirrors, including suppressed finals, dedupe only by
        // key so same-text markers from different source ids remain separate rows.
        const turn = await persistSessionTranscriptTurn({
            sessionId: currentEntry.sessionId,
            sessionKey: resolved.normalizedKey,
            storePath,
            ...(transcriptAgentId ? { agentId: transcriptAgentId } : {}),
        }, {
            cwd: currentEntry.spawnedCwd,
            ...(params.expectedSessionId ? { expectedSessionId: params.expectedSessionId } : {}),
            ...(params.expectedLifecycleRevision !== undefined
                ? { expectedLifecycleRevision: params.expectedLifecycleRevision }
                : {}),
            ...(params.expectedWriterRunId !== undefined
                ? { expectedWriterRunId: params.expectedWriterRunId }
                : {}),
            ...(params.expectedSessionState
                ? { expectedSessionState: params.expectedSessionState }
                : {}),
            ...(params.sessionLifecyclePatch
                ? { sessionLifecyclePatch: params.sessionLifecyclePatch }
                : {}),
            ...(params.config ? { config: params.config } : {}),
            ...(params.runId ? { runId: params.runId } : {}),
            updateMode: params.updateMode ?? "inline",
            onMessageCommitted: params.onMessageCommitted,
            touchSessionEntry: true,
            messages: [
                {
                    message: preparedUnkeyedMessage,
                    ...(params.eventId ? { eventId: params.eventId } : {}),
                    ...(explicitIdempotencyKey ? { idempotencyLookup: "scan" } : {}),
                    ...(explicitIdempotencyKey && params.beforeMessageWrite
                        ? {
                            prepareMessageAfterIdempotencyCheck: (candidate) => applyBeforeMessageWriteToAssistant({
                                message: candidate,
                                beforeMessageWrite: params.beforeMessageWrite,
                                explicitIdempotencyKey,
                                agentId: transcriptAgentId,
                                sessionKey: resolved.normalizedKey,
                            }),
                        }
                        : {}),
                    shouldAppend: async (appendTarget) => {
                        latestEquivalentAssistantId =
                            isRedundantDeliveryMirror(params.message) && !identifiedDeliveryMirror
                                ? await findLatestEquivalentAssistantMessageId(appendTarget, preparedUnkeyedMessage, params.config)
                                : undefined;
                        return !latestEquivalentAssistantId;
                    },
                },
            ],
        });
        if (turn.rejectedReason === "session-rebound") {
            return {
                ok: false,
                code: "session-rebound",
                reason: `session rebound for sessionKey: ${sessionKey}`,
            };
        }
        if (latestEquivalentAssistantId) {
            const anchor = readActiveTranscriptEntryAnchor({
                ...target,
                entryId: latestEquivalentAssistantId,
            });
            return {
                ok: true,
                target,
                messageId: latestEquivalentAssistantId,
                ...(anchor ? { anchor } : {}),
            };
        }
        const appendedResult = turn.messages[0];
        if (!appendedResult) {
            return {
                ok: false,
                code: "blocked",
                reason: "blocked by before_message_write",
            };
        }
        const { anchor, messageId } = appendedResult;
        if (!params.expectedSessionId) {
            try {
                await touchSqliteAssistantAppendSessionEntry({
                    agentId: transcriptAgentId,
                    currentEntry,
                    sessionKey: resolved.normalizedKey,
                    storePath,
                });
            }
            catch (err) {
                return {
                    ok: false,
                    reason: formatErrorMessage(err),
                };
            }
        }
        return { ok: true, target, messageId, ...(anchor ? { anchor } : {}) };
    };
    return await appendToSession(entry);
}
async function touchSqliteAssistantAppendSessionEntry(params) {
    const now = Date.now();
    const buildPatch = (entry) => ({
        updatedAt: Math.max(entry?.updatedAt ?? 0, now),
        sessionStartedAt: entry?.sessionStartedAt ?? params.currentEntry.sessionStartedAt ?? now,
    });
    await updateSessionEntry({
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        storePath: params.storePath,
    }, (entry) => {
        if (entry.sessionId !== params.currentEntry.sessionId) {
            return null;
        }
        return buildPatch(entry);
    });
}
function isRedundantDeliveryMirror(message) {
    return (message.provider === OPENCLAW_TRANSCRIPT_ARTIFACT_PROVIDER &&
        message.model === OPENCLAW_DELIVERY_MIRROR_MODEL);
}
async function readLatestVisibleTranscriptMessage(scope) {
    const events = await loadTranscriptEvents(scope).catch(() => []);
    const tree = scanSessionTranscriptTree(events);
    const visiblePath = selectSessionTranscriptTreePathNodes(tree, tree.leafId);
    const visibleEvents = visiblePath.length > 0
        ? visiblePath.map((node) => node.entry)
        : tree.hasLeafControl
            ? []
            : events;
    for (const event of visibleEvents.toReversed()) {
        if (!event || typeof event !== "object" || Array.isArray(event)) {
            continue;
        }
        const record = event;
        if (record.message === undefined) {
            continue;
        }
        return {
            ...(typeof record.id === "string" ? { id: record.id } : {}),
            message: record.message,
        };
    }
    return undefined;
}
function isIdentifiedDeliveryMirror(message) {
    const marker = message
        .openclawDeliveryMirror;
    return (isRedundantDeliveryMirror(message) &&
        (marker?.kind === "channel-final" ||
            marker?.kind === "channel-final-suppressed" ||
            marker?.kind === "message-tool-source-reply" ||
            marker?.kind === CRON_DIRECT_DELIVERY_CONTEXT_KIND));
}
function extractAssistantMessageText(message) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) {
        return null;
    }
    const parts = message.content
        .filter((part) => part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0)
        .map((part) => part.text.trim());
    return parts.length > 0 ? parts.join("\n").trim() : null;
}
async function findLatestEquivalentAssistantMessageId(target, message, config) {
    const expectedText = extractAssistantMessageText(redactTranscriptMessage(message, config));
    if (!expectedText) {
        return undefined;
    }
    if (target.storePath && target.sessionId) {
        const latest = await readLatestVisibleTranscriptMessage({
            ...(target.agentId ? { agentId: target.agentId } : {}),
            sessionId: target.sessionId,
            ...(target.sessionKey ? { sessionKey: target.sessionKey } : {}),
            storePath: target.storePath,
        });
        const latestMessage = latest?.message;
        if (latestMessage?.role !== "assistant") {
            return undefined;
        }
        const candidateText = latest
            ? extractAssistantMessageText(redactTranscriptMessage(latest.message, config))
            : undefined;
        return candidateText === expectedText ? latest?.id : undefined;
    }
    return undefined;
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
