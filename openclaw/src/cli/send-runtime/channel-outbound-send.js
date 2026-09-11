// Runtime send adapter used by CLI send commands for channel plugins.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { loadChannelOutboundAdapter } from "../../channels/plugins/outbound/load.js";
import { getRuntimeConfig } from "../../config/config.js";
import { PlatformMessageNotDispatchedError } from "../../infra/outbound/deliver-types.js";
function resolveRuntimeThreadId(opts) {
    return opts.messageThreadId ?? opts.threadId ?? opts.threadTs ?? undefined;
}
function resolveRuntimeReplyToId(opts) {
    const raw = opts.replyToMessageId ?? opts.replyToId;
    return raw == null ? undefined : normalizeOptionalString(String(raw));
}
/** Create a send runtime that dispatches text, media, or rich blocks through a channel plugin. */
export function createChannelOutboundRuntimeSend(params) {
    return {
        sendMessage: async (to, text, opts = {}) => {
            const outbound = await loadChannelOutboundAdapter(params.channelId);
            const threadId = resolveRuntimeThreadId(opts);
            const replyToId = resolveRuntimeReplyToId(opts);
            // Build context lazily so text/media/block branches share identical delivery metadata.
            const buildContext = () => ({
                cfg: opts.cfg ?? getRuntimeConfig(),
                to,
                text,
                mediaUrl: opts.mediaUrl,
                mediaAccess: opts.mediaAccess,
                mediaLocalRoots: opts.mediaLocalRoots,
                mediaReadFile: opts.mediaReadFile,
                accountId: opts.accountId,
                threadId,
                replyToId,
                silent: opts.silent,
                forceDocument: opts.forceDocument,
                formatting: opts.formatting ?? (opts.textMode === "html" ? { parseMode: "HTML" } : undefined),
                gifPlayback: opts.gifPlayback,
                gatewayClientScopes: opts.gatewayClientScopes,
                deliveryQueueId: opts.deliveryQueueId,
                deliveryPartIndex: opts.deliveryPartIndex,
                deliveryPartCount: opts.deliveryPartCount,
                onPlatformSendDispatch: opts.onPlatformSendDispatch,
            });
            const hasMedia = Boolean(opts.mediaUrl);
            if (opts.blocks && outbound?.sendPayload) {
                return await outbound.sendPayload({
                    ...buildContext(),
                    payload: {
                        text,
                        channelData: {
                            [params.channelId]: {
                                blocks: opts.blocks,
                            },
                        },
                    },
                });
            }
            if (hasMedia && outbound?.sendMedia) {
                return await outbound.sendMedia(buildContext());
            }
            if (!outbound?.sendText) {
                const cause = new Error(params.unavailableMessage);
                throw new PlatformMessageNotDispatchedError(params.unavailableMessage, { cause });
            }
            return await outbound.sendText(buildContext());
        },
    };
}
