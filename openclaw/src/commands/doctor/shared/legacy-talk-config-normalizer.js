// Legacy Talk config normalizer for provider shape and generic realtime aliases.
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeTalkSection } from "../../../config/talk.js";
function buildLegacyRealtimeTalkCompat(talk, normalizedTalk) {
    if (talk.realtime !== undefined) {
        return undefined;
    }
    const compat = {};
    for (const key of ["model", "mode", "transport", "brain"]) {
        if (talk[key] !== undefined) {
            compat[key] = talk[key];
        }
    }
    if (talk.voice !== undefined) {
        compat.speakerVoice = talk.voice;
    }
    if (Object.keys(compat).length === 0) {
        return undefined;
    }
    if (normalizedTalk.provider !== undefined) {
        compat.provider = normalizedTalk.provider;
    }
    if (normalizedTalk.providers !== undefined) {
        compat.providers = normalizedTalk.providers;
    }
    return normalizeTalkSection({ realtime: compat })?.realtime;
}
/** Normalize Talk provider shape and move only core-owned legacy realtime fields. */
export function normalizeLegacyTalkConfig(cfg, changes) {
    const rawTalk = cfg.talk;
    if (!isRecord(rawTalk)) {
        return cfg;
    }
    const normalizedTalk = normalizeTalkSection(rawTalk) ?? {};
    for (const key of ["voiceId", "voiceAliases", "modelId", "outputFormat", "apiKey"]) {
        if (rawTalk[key] !== undefined) {
            normalizedTalk[key] = rawTalk[key];
        }
    }
    const legacyRealtimeCompat = buildLegacyRealtimeTalkCompat(rawTalk, normalizedTalk);
    if (legacyRealtimeCompat) {
        normalizedTalk.realtime = legacyRealtimeCompat;
    }
    if (Object.keys(normalizedTalk).length === 0 || isDeepStrictEqual(normalizedTalk, rawTalk)) {
        return cfg;
    }
    changes.push("Normalized talk.provider/providers shape (trimmed provider ids and merged missing compatibility fields).");
    if (legacyRealtimeCompat) {
        changes.push("Moved legacy realtime Talk provider/model fields into talk.realtime.");
    }
    return {
        ...cfg,
        talk: normalizedTalk,
    };
}
