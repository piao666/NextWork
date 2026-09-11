/** Parses inline reply directives such as media, reply targets, audio, and silence. */
import { trySafeFileURLToPath } from "../../infra/local-file-access.js";
import { splitMediaFromOutput } from "../../media/parse.js";
import { parseInlineDirectives, stripInlineDirectiveTagsForDelivery, } from "../../utils/directive-tags.js";
import { isSilentReplyPayloadText, SILENT_REPLY_TOKEN } from "../tokens.js";
/** Parses media, reply-target, audio, and silent directives from reply text. */
export function parseReplyDirectives(raw, options = {}) {
    const split = splitMediaFromOutput(raw, {
        extractMarkdownImages: options.extractMarkdownImages,
        extractMediaDirectives: options.extractMediaDirectives,
    });
    let text = split.text ?? "";
    const replyParsed = parseInlineDirectives(text, {
        currentMessageId: options.currentMessageId,
        stripAudioTag: false,
        stripReplyTags: true,
    });
    text = stripInlineDirectiveTagsForDelivery(replyParsed.hasReplyTag ? replyParsed.text : text).text;
    const silentToken = options.silentToken ?? SILENT_REPLY_TOKEN;
    const isSilent = isSilentReplyPayloadText(text, silentToken);
    return {
        // Silent payloads must not leak the control token into channel delivery.
        text: isSilent ? "" : text,
        // Keep native path conversion outside the browser-shared parser and before reply policy.
        mediaUrls: split.mediaUrls?.map((source) => trySafeFileURLToPath(source) ?? source),
        replyToId: replyParsed.replyToId,
        replyToCurrent: replyParsed.replyToCurrent || undefined,
        replyToTag: replyParsed.hasReplyTag,
        audioAsVoice: split.audioAsVoice,
        isSilent,
    };
}
