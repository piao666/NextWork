// Terminal Core module implements safe text behavior.
import { stripAnsi } from "./ansi.js";
/** Return whether text contains C0 or C1 terminal control characters. */
export function hasTerminalControl(input) {
    for (const char of input) {
        const codePoint = char.codePointAt(0);
        if (codePoint !== undefined &&
            (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))) {
            return true;
        }
    }
    return false;
}
/**
 * Normalize untrusted text for single-line terminal/log rendering.
 */
export function sanitizeTerminalText(input) {
    const normalized = stripAnsi(input)
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n")
        .replace(/\t/g, "\\t");
    let sanitized = "";
    for (const char of normalized) {
        if (!hasTerminalControl(char)) {
            sanitized += char;
        }
    }
    return sanitized;
}
