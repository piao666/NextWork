import { parseTtsDirectives } from "./directives.js";
import { summarizeText } from "./tts-core.js";
import { getResolvedSpeechProviderConfig, resolveTtsProvider } from "./tts-provider-resolution.js";
import { resolveModelOverridePolicy } from "./tts-settings.js";
import { formatTtsProviderError, sanitizeTtsErrorForLog } from "./tts-synthesis-support.js";
import { resolveTtsSynthesisTarget, shouldDeliverTtsAsVoice, supportsNativeVoiceNoteTts, supportsTranscodedVoiceNoteTts, } from "./tts-synthesis.js";
export { setSpeechRuntimeAvailabilityGuard } from "./runtime-availability.js";
export { buildTtsSystemPromptHint, getTtsMaxLength, getTtsPersona, isSummarizationEnabled, isTtsEnabled, listTtsPersonas, resolveTtsAutoMode, resolveTtsConfig, resolveTtsPrefsPath, setTtsMachinePrefsPathResolver, } from "./tts-settings.js";
export { setSummarizationEnabled, setTtsAutoMode, setTtsEnabled, setTtsMaxLength, setTtsPersona, setTtsProvider, } from "./tts-settings-writes.js";
export { getLastTtsAttempt, listSpeechVoices, setLastTtsAttempt } from "./tts-payload.js";
export { getResolvedSpeechProviderConfig, isTtsProviderConfigured, resolveTtsProviderOrder, } from "./tts-provider-resolution.js";
export { prepareTtsRequest, resolveExplicitTtsOverrides } from "./tts-request.js";
export { streamSpeech, textToSpeechStream } from "./tts-streaming.js";
export { synthesizeSpeech } from "./tts-synthesis.js";
export { textToSpeechTelephony } from "./tts-telephony.js";
export function getTtsProvider(config, prefsPath) {
    return resolveTtsProvider(config, prefsPath);
}
export const testApi = {
    parseTtsDirectives,
    resolveModelOverridePolicy,
    supportsNativeVoiceNoteTts,
    supportsTranscodedVoiceNoteTts,
    resolveTtsSynthesisTarget,
    shouldDeliverTtsAsVoice,
    summarizeText,
    getResolvedSpeechProviderConfig,
    formatTtsProviderError,
    sanitizeTtsErrorForLog,
};
