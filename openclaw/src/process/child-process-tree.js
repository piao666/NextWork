import { signalProcessTree } from "./kill-tree.js";
export function shouldDetachChildForProcessTree() {
    return process.platform !== "win32";
}
export function signalChildProcessTree(child, signal) {
    if (typeof child.pid === "number" && child.pid > 0) {
        signalProcessTree(child.pid, signal, {
            detached: shouldDetachChildForProcessTree(),
        });
        return;
    }
    child.kill(signal);
}
export function forceKillChildProcessTree(child) {
    signalChildProcessTree(child, "SIGKILL");
}
