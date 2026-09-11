// Hashes installed plugin index records for change detection.
import crypto from "node:crypto";
import fs from "node:fs";
import { stableStringify } from "@openclaw/normalization-core/stable-stringify";
function hashString(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}
/** Hashes JSON-serializable data with SHA-256. */
export function hashJson(value) {
    return hashString(JSON.stringify(value));
}
/** Hashes JSON-like data independently of object property insertion order. */
export function hashStableJson(value) {
    return hashString(stableStringify(value));
}
/** Safely hashes a file, optionally recording required-file diagnostics. */
export function safeHashFile(params) {
    try {
        return crypto.createHash("sha256").update(fs.readFileSync(params.filePath)).digest("hex");
    }
    catch (err) {
        if (params.required) {
            params.diagnostics.push({
                level: "warn",
                ...(params.pluginId ? { pluginId: params.pluginId } : {}),
                source: params.filePath,
                message: `installed plugin index could not hash ${params.filePath}: ${err instanceof Error ? err.message : String(err)}`,
            });
        }
        return undefined;
    }
}
/** Reads a safe file signature for installed plugin index freshness checks. */
export function safeFileSignature(filePath) {
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) {
            return undefined;
        }
        return {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            ctimeMs: stat.ctimeMs,
        };
    }
    catch {
        return undefined;
    }
}
