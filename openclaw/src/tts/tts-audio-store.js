// File-backed TTS output is owned by the canonical media store.
import { mimeTypeFromFilePath } from "@openclaw/media-core/mime";
import { resolveGeneratedMediaMaxBytes } from "../media/configured-max-bytes.js";
import { saveMediaBuffer } from "../media/store.js";
const TTS_MEDIA_SUBDIR = "tool-speech-synthesis";
export const persistTtsAudioToMediaStore = async ({ audioBuffer, cfg, fileExtension, }) => {
    const originalFilename = `voice${fileExtension}`;
    const saved = await saveMediaBuffer(audioBuffer, mimeTypeFromFilePath(originalFilename), TTS_MEDIA_SUBDIR, resolveGeneratedMediaMaxBytes(cfg, "audio"), originalFilename);
    return saved.path;
};
