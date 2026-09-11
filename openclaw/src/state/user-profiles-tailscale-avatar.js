import { fileTypeFromBuffer } from "file-type";
import { readRemoteMediaBuffer } from "../media/fetch.js";
export const MAX_USER_PROFILE_AVATAR_BYTES = 512 * 1024;
export const USER_PROFILE_AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"];
const TAILSCALE_AVATAR_FETCH_TIMEOUT_MS = 5000;
const TAILSCALE_AVATAR_MAX_REDIRECTS = 3;
function toAvatarMime(value) {
    return USER_PROFILE_AVATAR_MIME_TYPES.includes(value)
        ? value
        : null;
}
export async function fetchTailscaleAvatar(url, options) {
    try {
        const timeoutMs = options.timeoutMs ?? TAILSCALE_AVATAR_FETCH_TIMEOUT_MS;
        const loaded = await readRemoteMediaBuffer({
            url,
            fetchImpl: options.fetchImpl,
            maxBytes: MAX_USER_PROFILE_AVATAR_BYTES,
            maxRedirects: TAILSCALE_AVATAR_MAX_REDIRECTS,
            timeoutMs,
            responseHeaderTimeoutMs: timeoutMs,
            readIdleTimeoutMs: timeoutMs,
            requestInit: { headers: { Accept: USER_PROFILE_AVATAR_MIME_TYPES.join(",") } },
        });
        const mime = toAvatarMime(loaded.contentType);
        const detected = await fileTypeFromBuffer(loaded.buffer);
        return mime && detected?.mime === mime ? { bytes: loaded.buffer, mime } : null;
    }
    catch {
        return null;
    }
}
