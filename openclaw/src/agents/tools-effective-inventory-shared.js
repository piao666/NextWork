import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { summarizeToolDescriptionText } from "./tool-description-summary.js";
import { resolveToolDisplay } from "./tool-display.js";
export function resolveEffectiveToolLabel(tool) {
    const rawLabel = normalizeOptionalString(tool.label) ?? "";
    if (rawLabel &&
        normalizeLowercaseStringOrEmpty(rawLabel) !== normalizeLowercaseStringOrEmpty(tool.name)) {
        return rawLabel;
    }
    return resolveToolDisplay({ name: tool.name }).title;
}
export function resolveEffectiveToolRawDescription(tool) {
    return normalizeOptionalString(tool.description) ?? "";
}
export function summarizeEffectiveToolDescription(tool) {
    return summarizeToolDescriptionText({
        rawDescription: resolveEffectiveToolRawDescription(tool),
        displaySummary: tool.displaySummary,
    });
}
export function disambiguateEffectiveToolLabels(entries, resolveSuffix) {
    const counts = new Map();
    for (const entry of entries) {
        counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
    }
    return entries.map((entry) => {
        if ((counts.get(entry.label) ?? 0) < 2) {
            return entry;
        }
        return { ...entry, label: `${entry.label} (${resolveSuffix(entry)})` };
    });
}
