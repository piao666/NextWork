// TTS preference mutations stay off the agent prompt's read-only import path.
import path from "node:path";
import { privateFileStoreSync } from "../infra/private-file-store.js";
import { canonicalizeSpeechProviderId } from "./provider-registry.js";
import { normalizeTtsPersonaId, readTtsPrefs } from "./tts-settings.js";
function updateTtsPrefs(prefsPath, update) {
    const prefs = readTtsPrefs(prefsPath);
    update(prefs);
    privateFileStoreSync(path.dirname(prefsPath)).writeText(path.basename(prefsPath), JSON.stringify(prefs, null, 2));
}
export function setTtsAutoMode(prefsPath, mode) {
    updateTtsPrefs(prefsPath, (prefs) => {
        const next = { ...prefs.tts };
        delete next.enabled;
        next.auto = mode;
        prefs.tts = next;
    });
}
export function setTtsEnabled(prefsPath, enabled) {
    setTtsAutoMode(prefsPath, enabled ? "always" : "off");
}
export function setTtsPersona(prefsPath, persona) {
    updateTtsPrefs(prefsPath, (prefs) => {
        const next = { ...prefs.tts };
        next.persona = normalizeTtsPersonaId(persona) ?? null;
        prefs.tts = next;
    });
}
export function setTtsProvider(prefsPath, provider) {
    updateTtsPrefs(prefsPath, (prefs) => {
        prefs.tts = { ...prefs.tts, provider: canonicalizeSpeechProviderId(provider) ?? provider };
    });
}
export function setTtsMaxLength(prefsPath, maxLength) {
    updateTtsPrefs(prefsPath, (prefs) => {
        prefs.tts = { ...prefs.tts, maxLength };
    });
}
export function setSummarizationEnabled(prefsPath, enabled) {
    updateTtsPrefs(prefsPath, (prefs) => {
        prefs.tts = { ...prefs.tts, summarize: enabled };
    });
}
