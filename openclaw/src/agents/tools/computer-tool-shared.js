export const COMPUTER_ACT_COMMAND = "computer.act";
export const SCREEN_SNAPSHOT_COMMAND = "screen.snapshot";
export const COMPUTER_REF_WIDTH = 1280;
export const SCREENSHOT_QUALITY = 0.85;
export const AFTER_ACTION_SCREENSHOT_DELAY_MS = 500;
export const MAX_WAIT_SECONDS = 100;
export const MAX_HOLD_SECONDS = 10;
export const MODEL_OBSERVATION_MAX_ELEMENTS = 200;
const COMPUTER_OBSERVATION_ACTIONS = new Set([
    "screenshot",
    "wait",
    "list_apps",
    "list_windows",
    "get_accessibility_tree",
    "get_cursor_position",
    "get_window_state",
    "zoom",
    "get_browser_state",
    "get_recording_state",
]);
// Observations may refresh frame/ref caches, but do not perform setup or input.
// Keep result handling and replay classification on the same action contract.
export function isComputerObservationAction(action, dialogAction) {
    return (action !== undefined &&
        (COMPUTER_OBSERVATION_ACTIONS.has(action) ||
            (action === "browser_dialog" && dialogAction === "inspect")));
}
