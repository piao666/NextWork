import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { runExec, spawnCommand } from "../../process/exec.js";
const OPEN_PATH_TIMEOUT_MS = 5000;
const XDG_OPEN_STARTUP_OBSERVATION_MS = 5000;
const XDG_OPEN_STDERR_MAX_CHARS = 4096;
function escapePowerShellSingleQuotedString(value) {
    return value.replaceAll("'", "''");
}
export function resolveOpenPathCommand(targetPath, platform = process.platform) {
    if (platform === "win32") {
        // Use a PowerShell string literal so the path stays data, not code.
        return {
            command: "powershell.exe",
            args: [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `Start-Process -FilePath '${escapePowerShellSingleQuotedString(targetPath)}'`,
            ],
        };
    }
    return {
        command: platform === "darwin" ? "open" : "xdg-open",
        args: [targetPath],
    };
}
async function observeXdgOpenStartup(command) {
    // xdg-open can synchronously own a foreground application. Observe startup
    // failures without making the Gateway own the launched application's lifetime.
    const child = spawnCommand([command.command, ...command.args], {
        buffer: false,
        cleanup: false,
        detached: true,
        reject: true,
        stdio: ["ignore", "ignore", "pipe"],
    });
    child.nodeChildProcess.unref();
    let stderrText = "";
    const stderr = child.stderr;
    stderr?.setEncoding("utf8");
    const onStderr = (chunk) => {
        if (stderrText.length >= XDG_OPEN_STDERR_MAX_CHARS) {
            return;
        }
        stderrText += truncateUtf16Safe(String(chunk), XDG_OPEN_STDERR_MAX_CHARS - stderrText.length);
    };
    stderr?.on("data", onStderr);
    await new Promise((resolve, reject) => {
        let observationComplete = false;
        const releaseStderr = (childSettled) => {
            stderr?.off("data", onStderr);
            if (childSettled) {
                stderr?.destroy();
                return;
            }
            // Keep draining after the observation window. Closing the pipe can send
            // SIGPIPE to a foreground application that writes diagnostics later.
            stderr?.resume();
            stderr?.unref?.();
        };
        const timer = setTimeout(() => {
            observationComplete = true;
            releaseStderr(false);
            resolve();
        }, XDG_OPEN_STARTUP_OBSERVATION_MS);
        void child.then(() => {
            clearTimeout(timer);
            releaseStderr(true);
            if (!observationComplete) {
                resolve();
            }
        }, (error) => {
            clearTimeout(timer);
            releaseStderr(true);
            if (observationComplete) {
                return;
            }
            const commandError = error instanceof Error ? error : new Error(String(error));
            const diagnostic = stderrText.trim();
            reject(diagnostic
                ? new Error(`${commandError.message}: ${diagnostic}`, { cause: commandError })
                : commandError);
        });
    });
}
export async function execOpenPath(command, platform = process.platform) {
    if (platform === "linux") {
        await observeXdgOpenStartup(command);
        return;
    }
    await runExec(command.command, command.args, {
        logOutput: false,
        timeoutMs: OPEN_PATH_TIMEOUT_MS,
    });
}
export function formatOpenPathError(error) {
    if (typeof error === "object" &&
        error &&
        "message" in error &&
        typeof error.message === "string") {
        return error.message;
    }
    return String(error);
}
export function isHeadlessOpenPathError(message) {
    return message.includes("xdg-open") && message.includes("no method available");
}
export function sanitizePathForLog(targetPath) {
    const sanitized = Array.from(targetPath, (char) => {
        const code = char.charCodeAt(0);
        return code < 0x20 || code === 0x7f ? "?" : char;
    }).join("");
    return sanitized.length > 120 ? `${truncateUtf16Safe(sanitized, 117)}...` : sanitized;
}
