// Resolves transcript source configuration from OpenClaw config.
import { normalizeOptionalString as readString } from "@openclaw/normalization-core/string-coerce";
const DEFAULT_TRANSCRIPTS_MAX_UTTERANCES = 2000;
function resolveAutoStart(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw
        .map((entry) => {
        const config = entry && typeof entry === "object" ? entry : {};
        const providerId = readString(config.providerId);
        if (!providerId) {
            return undefined;
        }
        return {
            providerId,
            sessionId: readString(config.sessionId),
            title: readString(config.title),
            accountId: readString(config.accountId),
            guildId: readString(config.guildId),
            channelId: readString(config.channelId),
            meetingUrl: readString(config.meetingUrl),
        };
    })
        .filter((entry) => entry !== undefined);
}
/** Normalize raw transcripts config into runtime settings. */
export function resolveTranscriptsConfig(raw) {
    const config = raw && typeof raw === "object" ? raw : {};
    return {
        enabled: config.enabled !== false,
        maxUtterances: DEFAULT_TRANSCRIPTS_MAX_UTTERANCES,
        autoStart: resolveAutoStart(config.autoStart),
    };
}
