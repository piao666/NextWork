import { normalizeOptionalString } from "../../packages/normalization-core/src/string-coerce.js";
import { MANIFEST_KEY } from "../compat/legacy-names.js";
import { isRecord } from "../utils.js";
export const DEFAULT_PLUGIN_ENTRY_CANDIDATES = [
    "index.ts",
    "index.js",
    "index.mjs",
    "index.cjs",
];
export function getPackageManifestMetadata(manifest) {
    if (!manifest) {
        return undefined;
    }
    return manifest[MANIFEST_KEY];
}
export function resolvePackageExtensionEntries(manifest) {
    const rawOpenClaw = manifest?.[MANIFEST_KEY];
    if (rawOpenClaw === undefined || rawOpenClaw === null) {
        return { status: "missing", entries: [] };
    }
    if (!isRecord(rawOpenClaw)) {
        return {
            status: "invalid",
            entries: [],
            error: "package.json openclaw must be an object",
        };
    }
    const raw = rawOpenClaw.extensions;
    if (raw === undefined || raw === null) {
        return { status: "missing", entries: [] };
    }
    if (!Array.isArray(raw)) {
        return {
            status: "invalid",
            entries: [],
            error: "package.json openclaw.extensions must be an array",
        };
    }
    const entries = [];
    for (const [index, entry] of raw.entries()) {
        const normalized = normalizeOptionalString(entry);
        if (!normalized) {
            return {
                status: "invalid",
                entries: [],
                error: `package.json openclaw.extensions[${index}] must be a non-empty string`,
            };
        }
        entries.push(normalized);
    }
    if (entries.length === 0) {
        return { status: "empty", entries: [] };
    }
    return { status: "ok", entries };
}
