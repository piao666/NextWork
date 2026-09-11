/**
 * Rendering helpers for session tool output in the TUI.
 *
 * Normalizes paths/text/image fallbacks before tool results are styled or truncated.
 */
import * as os from "node:os";
import { getCapabilities, getImageDimensions, imageFallback } from "@earendil-works/pi-tui";
import { shortenPathWithHome } from "../../../infra/home-display.js";
import { keyHint } from "../../modes/interactive/components/keybinding-hints.js";
import { sanitizeBinaryOutput } from "../../shell-utils.js";
import { DEFAULT_MAX_BYTES, formatSize } from "./truncate.js";
/** Shortens paths under the current home directory for display. */
export function shortenPath(path) {
    if (typeof path !== "string") {
        return "";
    }
    return shortenPathWithHome(path, { home: os.homedir(), prefix: "~" });
}
/** Returns a display string for string/nullish values, or null for unsupported values. */
export function str(value) {
    if (typeof value === "string") {
        return value;
    }
    if (value == null) {
        return "";
    }
    return null;
}
/** Replaces tabs with stable spaces so terminal layout does not shift by tab stop. */
export function replaceTabs(text) {
    return text.replace(/\t/g, "   ");
}
/** Normalizes raw terminal output before display. */
export function normalizeDisplayText(text) {
    return text.replace(/\r/g, "");
}
/** Extracts text output and image placeholders from a tool result. */
export function getTextOutput(result, showImages) {
    if (!result) {
        return "";
    }
    const textBlocks = result.content.filter((c) => c.type === "text");
    const imageBlocks = result.content.filter((c) => c.type === "image");
    let output = textBlocks
        .map((c) => sanitizeBinaryOutput(c.text || "", { ansiMode: "compat" }).replace(/\r/g, ""))
        .join("\n");
    const caps = getCapabilities();
    if (imageBlocks.length > 0 && (!caps.images || !showImages)) {
        // When inline images are unavailable, preserve visible evidence that media was returned.
        const imageIndicators = imageBlocks
            .map((img) => {
            const mimeType = img.mimeType ?? "image/unknown";
            const dims = img.data && img.mimeType
                ? (getImageDimensions(img.data, img.mimeType) ?? undefined)
                : undefined;
            return imageFallback(mimeType, dims);
        })
            .join("\n");
        output = output ? `${output}\n${imageIndicators}` : imageIndicators;
    }
    return output;
}
/** Renders bounded text output with the shared TUI expansion hint. */
export function formatSessionToolOutput(result, options, theme, showImages, collapsedLineLimit) {
    const output = getTextOutput(result, showImages).trim();
    if (!output) {
        return "";
    }
    const lines = output.split("\n");
    const maxLines = options.expanded ? lines.length : collapsedLineLimit;
    const displayLines = lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;
    let text = `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
    if (remaining > 0) {
        text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")})`;
    }
    return text;
}
export function appendSessionToolTruncationWarning(text, theme, options) {
    const warnings = [];
    if (options.limit) {
        warnings.push(`${options.limit.count} ${options.limit.noun} limit`);
    }
    if (options.truncation?.truncated) {
        warnings.push(`${formatSize(options.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    }
    warnings.push(...(options.additionalWarnings ?? []));
    if (warnings.length === 0) {
        return text;
    }
    return `${text}\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
}
/** Formats the invalid-argument marker with the active theme. */
export function invalidArgText(theme) {
    return theme.fg("error", "[invalid arg]");
}
