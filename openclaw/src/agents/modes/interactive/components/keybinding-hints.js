/**
 * Utilities for formatting keybinding hints in the UI.
 */
import { getKeybindings } from "@earendil-works/pi-tui";
import { interactiveAgentTheme as theme } from "../theme/theme.js";
function formatKeyPart(part) {
    return process.platform === "darwin" && part.toLowerCase() === "alt" ? "option" : part;
}
function formatKeyText(key) {
    return key
        .split("/")
        .map((k) => k
        .split("+")
        .map((part) => formatKeyPart(part))
        .join("+"))
        .join("/");
}
function formatKeys(keys) {
    if (keys.length === 0) {
        return "";
    }
    return formatKeyText(keys.join("/"));
}
export function keyText(keybinding) {
    return formatKeys(getKeybindings().getKeys(keybinding));
}
export function keyHint(keybinding, description) {
    return theme.fg("dim", keyText(keybinding)) + theme.fg("muted", ` ${description}`);
}
