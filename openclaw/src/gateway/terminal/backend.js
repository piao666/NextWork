import { spawnTerminalPty } from "../../process/terminal-pty.js";
export async function createLocalTerminalBackend(params, spawn = spawnTerminalPty) {
    const pty = await spawn(params);
    return {
        write: (data) => pty.write(data),
        resize: (cols, rows) => pty.resize(cols, rows),
        pause: () => pty.pause(),
        resume: () => pty.resume(),
        kill: () => pty.kill(),
        onData: (callback) => pty.onData(callback),
        onExit: (callback) => pty.onExit(callback),
    };
}
