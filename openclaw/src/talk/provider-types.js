// Talk provider types describe realtime voice provider configuration and APIs.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
export function realtimeVoiceAudioDurationMs(format, byteLength) {
    const bytesPerSample = format.encoding === "pcm16" ? 2 : 1;
    return (byteLength * 1000) / (format.sampleRateHz * format.channels * bytesPerSample);
}
export function toOpenAICompatibleRealtimeAudioFormat(format) {
    return format.encoding === "pcm16" ? { type: "audio/pcm", rate: 24000 } : { type: "audio/pcmu" };
}
export const REALTIME_VOICE_AUDIO_FORMAT_G711_ULAW_8KHZ = {
    encoding: "g711_ulaw",
    sampleRateHz: 8000,
    channels: 1,
};
export const REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ = {
    encoding: "pcm16",
    sampleRateHz: 24000,
    channels: 1,
};
/** Normalizes OpenAI-style realtime response status details into the shared Talk contract. */
export function normalizeRealtimeVoiceResponseOutcome(params) {
    const response = isRecord(params.response) ? params.response : undefined;
    const details = isRecord(response?.status_details) ? response.status_details : undefined;
    const rawError = isRecord(details?.error) ? details.error : undefined;
    const code = normalizeOptionalString(rawError?.code);
    const errorMessage = normalizeOptionalString(rawError?.message);
    const errorType = normalizeOptionalString(rawError?.type);
    const error = code || errorMessage || errorType
        ? {
            ...(code ? { code } : {}),
            ...(errorMessage ? { message: errorMessage } : {}),
            ...(errorType ? { type: errorType } : {}),
        }
        : undefined;
    const reason = normalizeOptionalString(details?.reason);
    const responseId = normalizeOptionalString(response?.id) ?? normalizeOptionalString(params.responseId);
    const base = responseId ? { responseId } : {};
    switch (response?.status) {
        case "completed":
            return { ...base, status: "completed" };
        case "cancelled":
            return { ...base, status: "cancelled", ...(reason ? { reason } : {}) };
        case "failed":
        case "incomplete": {
            const status = response.status;
            const detail = [reason, errorMessage ?? code ?? errorType].filter(Boolean).join(": ");
            return {
                ...base,
                status,
                ...(reason ? { reason } : {}),
                ...(error ? { error } : {}),
                message: `${params.providerLabel} response ${status}${detail ? `: ${detail}` : ""}`,
            };
        }
        default: {
            const rawStatus = normalizeOptionalString(response?.status);
            const detail = rawStatus ? `invalid status ${rawStatus}` : "missing terminal status";
            return {
                ...base,
                status: "failed",
                reason: "invalid_response_status",
                error: { type: "invalid_response_status", message: detail },
                message: `${params.providerLabel} response failed: ${detail}`,
            };
        }
    }
}
