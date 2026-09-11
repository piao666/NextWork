// Bounded data-URL cache for locally resolved assistant avatars. Kept apart
// from the avatar projection so cache policy (identity validation, LRU bound)
// stays independently testable with injected read/close seams.
import fs from "node:fs";
import { readOpenedLocalAgentAvatarDataUrl, } from "../agents/identity-avatar-file.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
const GATEWAY_AVATAR_DATA_URL_CACHE_MAX_ENTRIES = 4;
export function createGatewayAvatarDataUrlCache(params) {
    const maxEntries = params?.maxEntries ?? GATEWAY_AVATAR_DATA_URL_CACHE_MAX_ENTRIES;
    const read = params?.read ?? readOpenedLocalAgentAvatarDataUrl;
    const close = params?.close ?? ((fd) => fs.closeSync(fd));
    const entries = new Map();
    return {
        read(opened) {
            const cached = entries.get(opened.path);
            if (cached &&
                cached.ctimeMs === opened.stat.ctimeMs &&
                cached.dev === opened.stat.dev &&
                cached.ino === opened.stat.ino &&
                cached.mtimeMs === opened.stat.mtimeMs &&
                cached.size === opened.stat.size) {
                close(opened.fd);
                entries.delete(opened.path);
                entries.set(opened.path, cached);
                return cached.dataUrl;
            }
            entries.delete(opened.path);
            const dataUrl = read(opened);
            if (!dataUrl || maxEntries <= 0) {
                return dataUrl;
            }
            // The boundary-safe open already fstats the pinned descriptor. Reuse base64
            // only while its file identity and mtime/size match; otherwise an atomic
            // same-size replacement could leave stale identity data indefinitely.
            entries.set(opened.path, {
                ctimeMs: opened.stat.ctimeMs,
                dev: opened.stat.dev,
                ino: opened.stat.ino,
                mtimeMs: opened.stat.mtimeMs,
                size: opened.stat.size,
                dataUrl,
            });
            pruneMapToMaxSize(entries, maxEntries);
            return dataUrl;
        },
    };
}
