import { signalProcessTree } from "../process/kill-tree.js";
const AUTH_CHILD_FORCE_EXIT_MS = 1000;
function isChildRunning(child) {
    return child.exitCode === null && child.signalCode === null;
}
function signalAuthChild(child, signal) {
    if (child.pid) {
        // Auth shares the TUI foreground process group. POSIX must target only this PID;
        // Windows uses taskkill /T here so a cmd.exe launcher cannot strand its CLI child.
        signalProcessTree(child.pid, signal, { detached: false });
        return;
    }
    child.kill(signal);
}
export function createTuiAuthChildOwner() {
    let active = null;
    let closed = false;
    const clearActive = (owned) => {
        if (owned.forceTimer) {
            clearTimeout(owned.forceTimer);
            owned.forceTimer = undefined;
        }
        if (active === owned) {
            active = null;
        }
    };
    const cancel = (owned) => {
        if (!isChildRunning(owned.child)) {
            return;
        }
        signalAuthChild(owned.child, "SIGTERM");
        owned.forceTimer = setTimeout(() => {
            if (active !== owned || !isChildRunning(owned.child)) {
                return;
            }
            signalAuthChild(owned.child, "SIGKILL");
        }, AUTH_CHILD_FORCE_EXIT_MS);
        owned.forceTimer.unref?.();
    };
    return {
        get running() {
            return active !== null && isChildRunning(active.child);
        },
        spawnAndWait: async (spawnChild) => {
            if (closed) {
                throw new Error("TUI auth child owner is closed");
            }
            if (active) {
                throw new Error("TUI auth child is already running");
            }
            const owned = { child: spawnChild() };
            active = owned;
            return await new Promise((resolve, reject) => {
                let settled = false;
                const settle = (complete) => {
                    if (settled) {
                        return;
                    }
                    settled = true;
                    clearActive(owned);
                    complete();
                };
                owned.child.once("error", (error) => settle(() => reject(error)));
                owned.child.once("exit", (exitCode, signal) => settle(() => resolve({ exitCode, signal })));
            });
        },
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            if (active) {
                cancel(active);
            }
        },
    };
}
