/** Extracts and trust-filters media from embedded-agent tool results. */
import { asNonNegativeFiniteNumber, asPositiveFiniteNumber, } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { extractToolResultText } from "./embedded-agent-tool-results.js";
import { normalizeToolPolicyName } from "./tool-policy.js";
import { readToolResultDetails } from "./tool-result-error.js";
import { AUTOMATIONS_TOOL_NAME } from "./tools/automations-tool-name.js";
function pushUniqueMessagingMediaUrl(urls, seen, value) {
    if (typeof value !== "string") {
        return;
    }
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
        return;
    }
    seen.add(normalized);
    urls.push(normalized);
}
/** Collects messaging attachment references from tool-call arguments or result records. */
export function collectMessagingMediaUrlsFromRecord(record) {
    const urls = [];
    const seen = new Set();
    const pushAttachment = (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return;
        }
        const attachment = value;
        for (const candidate of [
            attachment.media,
            attachment.mediaUrl,
            attachment.path,
            attachment.filePath,
            attachment.fileUrl,
            attachment.url,
        ]) {
            pushUniqueMessagingMediaUrl(urls, seen, candidate);
        }
    };
    for (const candidate of [
        record.media,
        record.mediaUrl,
        record.path,
        record.filePath,
        record.fileUrl,
    ]) {
        pushUniqueMessagingMediaUrl(urls, seen, candidate);
    }
    if (Array.isArray(record.mediaUrls)) {
        for (const mediaUrl of record.mediaUrls) {
            pushUniqueMessagingMediaUrl(urls, seen, mediaUrl);
        }
    }
    if (Array.isArray(record.attachments)) {
        for (const attachment of record.attachments) {
            pushAttachment(attachment);
        }
    }
    return urls;
}
/** Collects messaging attachment references from a completed tool result. */
export function collectMessagingMediaUrlsFromToolResult(result) {
    const urls = [];
    const seen = new Set();
    const appendFromRecord = (value) => {
        if (!value || typeof value !== "object") {
            return;
        }
        for (const url of collectMessagingMediaUrlsFromRecord(value)) {
            if (!seen.has(url)) {
                seen.add(url);
                urls.push(url);
            }
        }
    };
    appendFromRecord(result);
    if (result && typeof result === "object") {
        appendFromRecord(result.details);
    }
    const outputText = extractToolResultText(result);
    if (outputText) {
        try {
            appendFromRecord(JSON.parse(outputText));
        }
        catch {
            // Ignore non-JSON tool output.
        }
    }
    return urls;
}
/** Extract an internal source-reply payload from a completed message tool result. */
const TRUSTED_TOOL_RESULT_MEDIA = new Set([
    "agents_list",
    "apply_patch",
    "browser",
    "canvas",
    AUTOMATIONS_TOOL_NAME,
    "edit",
    "exec",
    "gateway",
    "view_image",
    "image_generate",
    "memory_get",
    "memory_search",
    "message",
    "music_generate",
    "nodes",
    "process",
    "read",
    "session_status",
    "sessions_history",
    "sessions_list",
    "sessions_search",
    "sessions_send",
    "sessions_spawn",
    "subagents",
    "tts",
    "video_generate",
    "web_fetch",
    "web_search",
    "x_search",
    "write",
]);
const HTTP_URL_RE = /^https?:\/\//i;
function isCoreToolResultMediaTrustedName(toolName) {
    if (!toolName) {
        return false;
    }
    return TRUSTED_TOOL_RESULT_MEDIA.has(normalizeToolPolicyName(toolName));
}
function isExternalToolResult(result) {
    const details = readToolResultDetails(result);
    if (!details) {
        return false;
    }
    return typeof details.mcpServer === "string" || typeof details.mcpTool === "string";
}
function isToolResultMediaTrusted(toolName, result, trustedLocalMediaToolNames) {
    if (!toolName || isExternalToolResult(result)) {
        return false;
    }
    const registeredName = toolName.trim();
    if (registeredName && trustedLocalMediaToolNames?.has(registeredName) === true) {
        return true;
    }
    return isCoreToolResultMediaTrustedName(toolName);
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.embeddedSubscribeToolsTestApi")] = { isToolResultMediaTrusted };
}
function isTrustedOwnedTtsLocalMedia(toolName, result, trustedLocalMediaToolNames) {
    if (!toolName ||
        !isToolResultMediaTrusted(toolName, result, trustedLocalMediaToolNames) ||
        normalizeToolPolicyName(toolName) !== "tts") {
        return false;
    }
    const media = readToolResultDetails(result)?.media;
    if (!media || typeof media !== "object" || Array.isArray(media)) {
        return false;
    }
    return media.trustedLocalMedia === true;
}
export function filterToolResultMediaUrls(toolName, mediaUrls, result, trustedLocalMediaToolNames) {
    if (mediaUrls.length === 0) {
        return mediaUrls;
    }
    const trustedOwnedTtsLocalMedia = isTrustedOwnedTtsLocalMedia(toolName, result, trustedLocalMediaToolNames);
    if (isToolResultMediaTrusted(toolName, result, trustedLocalMediaToolNames)) {
        // When the current run provides its exact trusted local-media tool names,
        // require the raw emitted tool name to match one of them before allowing
        // local media paths.
        // This blocks normalized aliases and case-variant collisions such as
        // "Bash" -> "bash" or "Web_Search" -> "web_search" from inheriting a
        // registered tool's media trust. TTS-generated local files carry a
        // separate trusted-media flag from the owned tool result, so they can
        // survive runs whose exact trusted set omitted the raw tts name.
        if (trustedLocalMediaToolNames !== undefined) {
            if (!trustedOwnedTtsLocalMedia) {
                const registeredName = toolName?.trim();
                if (!registeredName || !trustedLocalMediaToolNames.has(registeredName)) {
                    return mediaUrls.filter((url) => HTTP_URL_RE.test(url.trim()));
                }
            }
        }
        return mediaUrls;
    }
    return mediaUrls.filter((url) => HTTP_URL_RE.test(url.trim()));
}
function readToolResultDetailsMedia(result) {
    const details = readToolResultDetails(result);
    const media = details?.media && typeof details.media === "object" && !Array.isArray(details.media)
        ? details.media
        : undefined;
    return media;
}
const REPLY_ATTACHMENT_METADATA_KEYS = new Set([
    "type",
    "path",
    "url",
    "mediaUrl",
    "filePath",
    "mimeType",
    "name",
    "sizeBytes",
    "durationMs",
    "width",
    "height",
]);
function collectStructuredMedia(media) {
    const mediaUrls = [];
    const seen = new Set();
    const attachmentsByUrl = new Map();
    const pushString = (value, attachment) => {
        pushUniqueMessagingMediaUrl(mediaUrls, seen, value);
        const normalized = typeof value === "string" ? value.trim() : "";
        if (normalized && attachment && !attachmentsByUrl.has(normalized)) {
            attachmentsByUrl.set(normalized, attachment);
        }
    };
    const pushAttachment = (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return;
        }
        const record = value;
        // Provider metadata can break Gateway delivery; media trust remains policy-owned.
        const attachment = Object.fromEntries(Object.entries(record).filter(([key, entry]) => {
            if (!REPLY_ATTACHMENT_METADATA_KEYS.has(key)) {
                return false;
            }
            if (key === "type") {
                return entry === "image" || entry === "audio" || entry === "video" || entry === "file";
            }
            if (key === "width" || key === "height") {
                return asPositiveFiniteNumber(entry) !== undefined;
            }
            if (key === "sizeBytes" || key === "durationMs") {
                return asNonNegativeFiniteNumber(entry) !== undefined;
            }
            return typeof entry === "string";
        }));
        for (const key of ["media", "path", "url", "mediaUrl", "filePath", "fileUrl"]) {
            pushString(record[key], attachment);
        }
    };
    pushString(media.media);
    pushString(media.path);
    pushString(media.url);
    pushString(media.mediaUrl);
    pushString(media.filePath);
    pushString(media.fileUrl);
    if (Array.isArray(media.mediaUrls)) {
        for (const value of media.mediaUrls) {
            pushString(value);
        }
    }
    if (Array.isArray(media.attachments)) {
        for (const attachment of media.attachments) {
            pushAttachment(attachment);
        }
    }
    return {
        mediaUrls,
        ...(attachmentsByUrl.size > 0
            ? { attachments: mediaUrls.map((url) => attachmentsByUrl.get(url) ?? {}) }
            : {}),
    };
}
function isNonOutboundToolResultMedia(media) {
    return media.outbound === false;
}
function hasImageContentBlock(content) {
    for (const item of content) {
        if (!item || typeof item !== "object") {
            continue;
        }
        const entry = item;
        if (entry.type === "image") {
            return true;
        }
    }
    return false;
}
export function extractToolResultMediaArtifact(result) {
    if (!result || typeof result !== "object") {
        return undefined;
    }
    const record = result;
    const detailsMedia = readToolResultDetailsMedia(record);
    if (detailsMedia) {
        if (isNonOutboundToolResultMedia(detailsMedia)) {
            return undefined;
        }
        const structuredMedia = collectStructuredMedia(detailsMedia);
        if (structuredMedia.mediaUrls.length > 0) {
            return {
                ...structuredMedia,
                ...(detailsMedia.audioAsVoice === true ? { audioAsVoice: true } : {}),
                ...(detailsMedia.trustedLocalMedia === true ? { trustedLocalMedia: true } : {}),
            };
        }
    }
    const content = Array.isArray(record.content) ? record.content : null;
    if (!content) {
        return undefined;
    }
    // Fall back to legacy details.path when image content exists but no
    // structured media details.
    if (hasImageContentBlock(content)) {
        const details = record.details;
        const p = normalizeOptionalString(details?.path) ?? "";
        if (p) {
            return { mediaUrls: [p] };
        }
    }
    return undefined;
}
