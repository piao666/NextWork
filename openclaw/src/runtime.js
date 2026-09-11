// Re-exports terminal runtime helpers used by CLI command implementations.
import { clearActiveProgressLine } from "../packages/terminal-core/src/progress-line.js";
import { restoreTerminalState } from "../packages/terminal-core/src/restore.js";
import { loggingState } from "./logging/state.js";
function shouldEmitRuntimeLog(env = process.env) {
    if (env.VITEST !== "true") {
        return true;
    }
    if (env.OPENCLAW_TEST_RUNTIME_LOG === "1") {
        return true;
    }
    const maybeMockedLog = console.log;
    return typeof maybeMockedLog.mock === "object";
}
function shouldEmitRuntimeStdout(env = process.env) {
    if (env.VITEST !== "true") {
        return true;
    }
    if (env.OPENCLAW_TEST_RUNTIME_LOG === "1") {
        return true;
    }
    const stdout = process.stdout;
    return typeof stdout.write.mock === "object";
}
function isPipeClosedError(err) {
    const code = err?.code;
    return code === "EPIPE" || code === "EIO";
}
function hasRuntimeOutputWriter(runtime) {
    return typeof runtime.writeStdout === "function";
}
function writeStdout(value) {
    if (!shouldEmitRuntimeStdout()) {
        return;
    }
    clearActiveProgressLine();
    const line = value.endsWith("\n") ? value : `${value}\n`;
    try {
        process.stdout.write(line);
    }
    catch (err) {
        if (isPipeClosedError(err)) {
            return;
        }
        throw err;
    }
}
function createRuntimeIo() {
    return {
        log: (...args) => {
            if (!shouldEmitRuntimeLog()) {
                return;
            }
            clearActiveProgressLine();
            console.log(...args);
        },
        error: (...args) => {
            clearActiveProgressLine();
            console.error(...args);
        },
        writeStdout,
        writeJson: (value, space = 2) => {
            writeStdout(JSON.stringify(value, null, space > 0 ? space : undefined));
        },
    };
}
/** Keep terminal reset bytes off stdout when the invocation owns machine-readable output. */
export function restoreRuntimeTerminalState(reason, options = {}) {
    const resetStream = options.resetStream ?? (loggingState.forceConsoleToStderr ? process.stderr : undefined);
    restoreTerminalState(reason, {
        ...options,
        ...(resetStream ? { resetStream } : {}),
    });
}
export const defaultRuntime = {
    ...createRuntimeIo(),
    exit: (code, opts) => {
        restoreRuntimeTerminalState("runtime exit", {
            resumeStdinIfPaused: false,
            ...(opts?.resetStream ? { resetStream: opts.resetStream } : {}),
        });
        process.exit(code);
        throw new Error("unreachable"); // satisfies tests when mocked
    },
};
/** Signals a deferred or non-exiting runtime exit so callers can unwind owned resources. */
export class ExitError extends Error {
    code;
    constructor(code, message) {
        super(message ?? `exit ${code}`);
        this.code = code;
        this.name = "ExitError";
    }
}
export function createNonExitingRuntime() {
    return {
        ...createRuntimeIo(),
        exit: (code, _opts) => {
            throw new ExitError(code);
        },
    };
}
export function writeRuntimeJson(runtime, value, space = 2) {
    if (hasRuntimeOutputWriter(runtime)) {
        runtime.writeJson(value, space);
        return;
    }
    runtime.log(JSON.stringify(value, null, space > 0 ? space : undefined));
}
export function writeRuntimeStdout(runtime, value) {
    if (hasRuntimeOutputWriter(runtime)) {
        runtime.writeStdout(value);
        return;
    }
    runtime.log(value);
}
