/** Public TTS runtime barrel exposed to core callers and plugin SDK facades. */
import { assertSecretOwnerAvailable } from "../secrets/runtime-degraded-state.js";
import { readConfigMachineState } from "../state/config-machine-state.js";
import { setSpeechRuntimeAvailabilityGuard, setTtsMachinePrefsPathResolver, } from "./runtime-api.js";
import { persistTtsAudioToMediaStore } from "./tts-audio-store.js";
import { maybeApplyTtsToPayloadCore } from "./tts-payload.js";
import { textToSpeechCore } from "./tts-synthesis.js";
setSpeechRuntimeAvailabilityGuard(() => {
    assertSecretOwnerAvailable("capability", "tts");
});
setTtsMachinePrefsPathResolver(() => readConfigMachineState("tts.prefsPath"));
export function textToSpeech(params) {
    return textToSpeechCore(params, persistTtsAudioToMediaStore);
}
export function maybeApplyTtsToPayload(params) {
    return maybeApplyTtsToPayloadCore(params, persistTtsAudioToMediaStore);
}
export { getLastTtsAttempt, getResolvedSpeechProviderConfig, getTtsMaxLength, getTtsPersona, getTtsProvider, isSummarizationEnabled, isTtsEnabled, isTtsProviderConfigured, listSpeechVoices, listTtsPersonas, resolveExplicitTtsOverrides, resolveTtsConfig, resolveTtsPrefsPath, resolveTtsProviderOrder, setLastTtsAttempt, setSummarizationEnabled, setTtsEnabled, setTtsMaxLength, setTtsPersona, setTtsProvider, synthesizeSpeech, } from "./runtime-api.js";
