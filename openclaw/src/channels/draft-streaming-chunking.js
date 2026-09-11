// Shared resolver for channel live-preview draft chunk thresholds.
import { resolveTextChunkLimit } from "../auto-reply/chunk.js";
import { resolveAccountEntry } from "../routing/account-lookup.js";
import { normalizeAccountId } from "../routing/session-key.js";
import { resolveChannelStreamingPreviewChunk } from "./streaming.js";
const DEFAULT_DRAFT_STREAM_MIN = 200;
const DEFAULT_DRAFT_STREAM_MAX = 800;
export function resolveChannelDraftStreamingChunking(cfg, channelId, accountId, opts) {
    const textLimit = resolveTextChunkLimit(cfg, channelId, accountId, {
        fallbackLimit: opts.fallbackLimit,
    });
    const normalizedAccountId = normalizeAccountId(accountId);
    const channelCfg = cfg?.channels?.[channelId];
    const accountCfg = resolveAccountEntry(channelCfg?.accounts, normalizedAccountId);
    const draftCfg = resolveChannelStreamingPreviewChunk(accountCfg) ??
        resolveChannelStreamingPreviewChunk(channelCfg);
    const maxRequested = Math.max(1, Math.floor(draftCfg?.maxChars ?? DEFAULT_DRAFT_STREAM_MAX));
    const maxChars = Math.max(1, Math.min(maxRequested, textLimit));
    const minRequested = Math.max(1, Math.floor(draftCfg?.minChars ?? DEFAULT_DRAFT_STREAM_MIN));
    const minChars = Math.min(minRequested, maxChars);
    const breakPreference = draftCfg?.breakPreference === "newline" || draftCfg?.breakPreference === "sentence"
        ? draftCfg.breakPreference
        : "paragraph";
    return { minChars, maxChars, breakPreference };
}
