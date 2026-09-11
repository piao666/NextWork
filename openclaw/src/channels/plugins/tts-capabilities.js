/**
 * Channel TTS voice capability resolver.
 *
 * Reads channel-advertised voice delivery support for prompt and runtime routing.
 */
import { getChannelPlugin, normalizeChannelId } from "./registry.js";
export function resolveChannelTtsVoiceDelivery(channel) {
    const channelId = normalizeChannelId(channel);
    if (!channelId) {
        return undefined;
    }
    return getChannelPlugin(channelId)?.capabilities.tts?.voice;
}
