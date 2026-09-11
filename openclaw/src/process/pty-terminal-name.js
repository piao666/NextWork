import { resolveEnvironmentValue } from "../infra/process-env.js";
const DEFAULT_PTY_TERMINAL_NAME = "xterm-256color";
export function readPtyTerminalName(env, platform) {
    return resolveEnvironmentValue(env, "TERM", platform);
}
export function resolvePtyTerminalName(value) {
    const normalized = value?.trim();
    return !normalized || normalized.toLowerCase() === "dumb"
        ? DEFAULT_PTY_TERMINAL_NAME
        : normalized;
}
export function setPtyTerminalName(params) {
    if (params.platform === "win32") {
        for (const key of Object.keys(params.env)) {
            if (key !== "TERM" && key.toLowerCase() === "term") {
                delete params.env[key];
            }
        }
    }
    params.env.TERM = params.name;
}
