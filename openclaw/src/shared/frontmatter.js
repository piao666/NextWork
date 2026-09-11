// Shared frontmatter helpers parse Markdown frontmatter blocks and body text.
import { normalizeOptionalLowercaseString, readStringValue, } from "@openclaw/normalization-core/string-coerce";
import { normalizeCsvOrLooseStringList } from "@openclaw/normalization-core/string-normalization";
import JSON5 from "json5";
import { LEGACY_MANIFEST_KEYS, MANIFEST_KEY } from "../compat/legacy-names.js";
import { parseBooleanValue } from "../utils/boolean.js";
/** Normalizes comma-delimited or loose array metadata fields into string lists. */
export function normalizeStringList(input) {
    return normalizeCsvOrLooseStringList(input);
}
/** Reads a frontmatter field only when it is represented as a string value. */
export function getFrontmatterString(frontmatter, key) {
    return readStringValue(frontmatter[key]);
}
/** Parses boolean frontmatter strings while preserving the caller's default for missing values. */
export function parseFrontmatterBool(value, fallback) {
    const parsed = parseBooleanValue(value);
    return parsed === undefined ? fallback : parsed;
}
/** Parses the JSON5 OpenClaw manifest block embedded inside a string frontmatter field. */
export function resolveOpenClawManifestBlock(params) {
    const raw = getFrontmatterString(params.frontmatter, params.key ?? "metadata");
    if (!raw) {
        return undefined;
    }
    try {
        const parsed = JSON5.parse(raw);
        if (!parsed || typeof parsed !== "object") {
            return undefined;
        }
        const manifestKeys = [MANIFEST_KEY, ...LEGACY_MANIFEST_KEYS];
        // Prefer the current manifest key, but still read legacy names for existing skill/hook files.
        for (const key of manifestKeys) {
            const candidate = parsed[key];
            if (candidate && typeof candidate === "object") {
                return candidate;
            }
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
/** Extracts normalized runtime requirement lists from an OpenClaw manifest block. */
export function resolveOpenClawManifestRequires(metadataObj) {
    const requiresRaw = typeof metadataObj.requires === "object" && metadataObj.requires !== null
        ? metadataObj.requires
        : undefined;
    if (!requiresRaw) {
        return undefined;
    }
    return {
        bins: normalizeStringList(requiresRaw.bins),
        anyBins: normalizeStringList(requiresRaw.anyBins),
        env: normalizeStringList(requiresRaw.env),
        config: normalizeStringList(requiresRaw.config),
    };
}
/** Parses manifest install entries with a caller-owned parser and drops unsupported specs. */
export function resolveOpenClawManifestInstall(metadataObj, parseInstallSpec) {
    const installRaw = Array.isArray(metadataObj.install) ? metadataObj.install : [];
    return installRaw
        .map((entry) => parseInstallSpec(entry))
        .filter((entry) => Boolean(entry));
}
/** Extracts normalized OS allowlist entries from an OpenClaw manifest block. */
export function resolveOpenClawManifestOs(metadataObj) {
    return normalizeStringList(metadataObj.os);
}
/** Parses kind/type plus common install fields shared by package-manager install specs. */
export function parseOpenClawManifestInstallBase(input, allowedKinds) {
    if (!input || typeof input !== "object") {
        return undefined;
    }
    const raw = input;
    const kindRaw = typeof raw.kind === "string" ? raw.kind : typeof raw.type === "string" ? raw.type : "";
    const kind = normalizeOptionalLowercaseString(kindRaw) ?? "";
    if (!allowedKinds.includes(kind)) {
        return undefined;
    }
    const spec = {
        raw,
        kind,
    };
    if (typeof raw.id === "string") {
        spec.id = raw.id;
    }
    if (typeof raw.label === "string") {
        spec.label = raw.label;
    }
    const bins = normalizeStringList(raw.bins);
    if (bins.length > 0) {
        spec.bins = bins;
    }
    return spec;
}
/** Copies optional common install fields onto a caller-specific install spec object. */
export function applyOpenClawManifestInstallCommonFields(spec, parsed) {
    if (parsed.id) {
        spec.id = parsed.id;
    }
    if (parsed.label) {
        spec.label = parsed.label;
    }
    if (parsed.bins) {
        spec.bins = parsed.bins;
    }
    return spec;
}
