// Resolves platform-specific commands for best-effort browser opening.
import path from "node:path";
import { runCommandWithTimeout } from "../process/exec.js";
import { detectBinary } from "./detect-binary.js";
import { getWindowsInstallRoots } from "./windows-install-roots.js";
import { isWSL } from "./wsl.js";
function shouldSkipBrowserOpenInTests() {
    if (process.env.VITEST) {
        return true;
    }
    return process.env.NODE_ENV === "test";
}
function resolveWindowsRundll32Path() {
    const { systemRoot } = getWindowsInstallRoots();
    return path.win32.join(systemRoot, "System32", "rundll32.exe");
}
function normalizeBrowserOpenUrl(raw) {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        return parsed.toString();
    }
    catch {
        return null;
    }
}
/** Resolve the platform command used to open an HTTP(S) URL in a browser. */
export async function resolveBrowserOpenCommand(environment = {}) {
    const platform = environment.platform ?? process.platform;
    const env = environment.env ?? process.env;
    const hasDisplay = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    const isSsh = Boolean(env.SSH_CLIENT) || Boolean(env.SSH_TTY) || Boolean(env.SSH_CONNECTION);
    if (isSsh && !hasDisplay && platform !== "win32" && platform !== "darwin") {
        return { argv: null, reason: "ssh-no-display" };
    }
    if (platform === "win32") {
        const rundll32 = resolveWindowsRundll32Path();
        return {
            argv: [rundll32, "url.dll,FileProtocolHandler"],
            command: rundll32,
        };
    }
    if (platform === "darwin") {
        const hasOpen = await detectBinary("open");
        return hasOpen ? { argv: ["open"], command: "open" } : { argv: null, reason: "missing-open" };
    }
    if (platform === "linux") {
        const wsl = await isWSL(environment);
        if (!hasDisplay && !wsl) {
            return { argv: null, reason: "no-display" };
        }
        if (wsl) {
            const hasWslview = await detectBinary("wslview");
            if (hasWslview) {
                return { argv: ["wslview"], command: "wslview" };
            }
            if (!hasDisplay) {
                return { argv: null, reason: "wsl-no-wslview" };
            }
        }
        const hasXdgOpen = await detectBinary("xdg-open");
        return hasXdgOpen
            ? { argv: ["xdg-open"], command: "xdg-open" }
            : { argv: null, reason: "missing-xdg-open" };
    }
    return { argv: null, reason: "unsupported-platform" };
}
/** Report whether browser opening is currently available. */
export async function detectBrowserOpenSupport(environment = {}) {
    const resolved = await resolveBrowserOpenCommand(environment);
    if (!resolved.argv) {
        return { ok: false, reason: resolved.reason };
    }
    return { ok: true, command: resolved.command };
}
/** Open a safe HTTP(S) URL in the user's browser when the platform supports it. */
export async function openUrl(url) {
    if (shouldSkipBrowserOpenInTests()) {
        return false;
    }
    const normalizedUrl = normalizeBrowserOpenUrl(url);
    if (!normalizedUrl) {
        return false;
    }
    const resolved = await resolveBrowserOpenCommand();
    if (!resolved.argv) {
        return false;
    }
    const command = [...resolved.argv];
    command.push(normalizedUrl);
    try {
        const result = await runCommandWithTimeout(command, { timeoutMs: 5000 });
        return result.code === 0 && result.termination === "exit";
    }
    catch {
        return false;
    }
}
