// Boot-run echo guard: tracks the active boot prompt per session key so that
// downstream user-visible delivery paths (currently the message tool) can
// suppress fallback-model echoes that copy substantial portions of the boot
// prompt without preserving the internal-runtime-context delimiters.
//
// The marker-based strip in `stripInternalRuntimeContext` only catches
// echoes that include the delimiter lines verbatim. A model that paraphrases
// out the wrapper but reproduces a long contiguous chunk of the BOOT.md
// content would slip past the marker strip and reach the user. This module
// adds a defense-in-depth substantial-echo check using the active boot prompt
// as the comparison source. Refs #53732.
import { sliceUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
const MIN_ECHO_CHARS = 80;
function sliceEchoWindow(input, start, length) {
    const window = sliceUtf16Safe(input, start, start + length);
    return window.length === length ? window : undefined;
}
const bootContextBySessionKey = new Map();
const bootChunksByNormalizedPrompt = new Map();
function normalizeEchoComparisonText(text) {
    return text.replace(/\s+/gu, " ").trim();
}
function getBootPromptChunks(normalizedBootPrompt, minLen) {
    let chunksByLength = bootChunksByNormalizedPrompt.get(normalizedBootPrompt);
    if (!chunksByLength) {
        chunksByLength = new Map();
        bootChunksByNormalizedPrompt.set(normalizedBootPrompt, chunksByLength);
    }
    const cached = chunksByLength.get(minLen);
    if (cached) {
        return cached;
    }
    const chunks = new Set();
    for (let i = 0; i <= normalizedBootPrompt.length - minLen; i += 1) {
        const chunk = sliceEchoWindow(normalizedBootPrompt, i, minLen);
        if (chunk) {
            chunks.add(chunk);
        }
    }
    chunksByLength.set(minLen, chunks);
    return chunks;
}
export function setBootEchoContextForSession(sessionKey, bootPrompt) {
    if (!sessionKey || !bootPrompt) {
        return;
    }
    const normalizedBootPrompt = normalizeEchoComparisonText(bootPrompt);
    if (normalizedBootPrompt.length >= MIN_ECHO_CHARS) {
        getBootPromptChunks(normalizedBootPrompt, MIN_ECHO_CHARS);
    }
    bootContextBySessionKey.set(sessionKey, { bootPrompt, normalizedBootPrompt });
}
export function clearBootEchoContextForSession(sessionKey) {
    if (!sessionKey) {
        return;
    }
    const context = bootContextBySessionKey.get(sessionKey);
    if (context) {
        bootChunksByNormalizedPrompt.delete(context.normalizedBootPrompt);
    }
    bootContextBySessionKey.delete(sessionKey);
}
export function getBootEchoContextForSession(sessionKey) {
    if (!sessionKey) {
        return undefined;
    }
    return bootContextBySessionKey.get(sessionKey)?.bootPrompt;
}
/**
 * Returns true if `outboundText` contains a contiguous substring of
 * `bootPrompt` of at least `minLen` characters, ignoring leading/trailing
 * whitespace on the boot prompt itself. Short boot prompts (< minLen chars)
 * never trigger to avoid suppressing legitimate short BOOT.md-directed
 * sends like a literal "good morning".
 */
function containsSubstantialBootEcho(outboundText, bootPrompt, minLen = MIN_ECHO_CHARS) {
    const haystack = normalizeEchoComparisonText(outboundText ?? "");
    const needle = normalizeEchoComparisonText(bootPrompt ?? "");
    if (haystack.length < minLen || needle.length < minLen) {
        return false;
    }
    const bootChunks = getBootPromptChunks(needle, minLen);
    const nextBootChunks = getBootPromptChunks(needle, minLen + 1);
    for (let i = 0; i <= haystack.length - minLen; i += 1) {
        const chunk = sliceEchoWindow(haystack, i, minLen);
        const nextChunk = sliceEchoWindow(haystack, i, minLen + 1);
        if ((chunk && bootChunks.has(chunk)) || (nextChunk && nextBootChunks.has(nextChunk))) {
            return true;
        }
    }
    return false;
}
/**
 * Removes any user-supplied outbound text that substantially echoes the
 * active boot prompt. Returns an empty string when an echo is detected so
 * the caller can either drop the send entirely or treat the outbound text
 * as empty. The boot prompt itself is unchanged.
 */
export function stripBootEchoFromOutboundText(outboundText, bootPrompt) {
    if (!bootPrompt) {
        return outboundText;
    }
    return containsSubstantialBootEcho(outboundText, bootPrompt) ? "" : outboundText;
}
