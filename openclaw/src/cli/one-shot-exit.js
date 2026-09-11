import { defaultRuntime, ExitError } from "../runtime.js";
const SYSTEM_CA_FLAG = "--use-system-ca";
const ONE_SHOT_EXIT_DRAIN_TIMEOUT_MS = 5000;
let requestedExitCode;
function resolveVitestWorkerMarkers() {
    const processMarkers = process;
    const globalMarkers = globalThis;
    return {
        tinypoolState: processMarkers["__tinypool_state__"],
        vitestWorker: globalMarkers["__vitest_worker__"],
    };
}
function hasNodeRuntimeOption(option, env, execArgv) {
    const normalize = (value) => value.replaceAll("_", "-");
    if (execArgv.some((arg) => normalize(arg) === option)) {
        return true;
    }
    return (env.NODE_OPTIONS ?? "").split(/\s+/u).some((token) => {
        const quote = token[0];
        const unquoted = (quote === '"' || quote === "'") && token.at(-1) === quote ? token.slice(1, -1) : token;
        return normalize(unquoted) === option;
    });
}
function resolveProcessExitCode(fallback = 0) {
    const value = process.exitCode;
    if (typeof value === "number") {
        return Number.isInteger(value) ? value : fallback;
    }
    if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) {
        return Number.parseInt(value, 10);
    }
    return fallback;
}
function isVitestWorker(env, markers = resolveVitestWorkerMarkers()) {
    const hasVitestEnv = env.VITEST === "true" ||
        env.VITEST === "1" ||
        env.VITEST_POOL_ID !== undefined ||
        env.VITEST_WORKER_ID !== undefined;
    return (hasVitestEnv && (markers.tinypoolState !== undefined || markers.vitestWorker !== undefined));
}
function requestExitAfterSystemCaCliCompletion(runtime = defaultRuntime, params = {}) {
    const env = params.env ?? process.env;
    const execArgv = params.execArgv ?? process.execArgv;
    const platform = params.platform ?? process.platform;
    const usesSystemCa = env.NODE_USE_SYSTEM_CA === "1" || hasNodeRuntimeOption(SYSTEM_CA_FLAG, env, execArgv);
    if (platform !== "darwin" || !usesSystemCa || runtime !== defaultRuntime) {
        return false;
    }
    if (requestedExitCode === undefined) {
        requestedExitCode = params.exitCode ?? "process";
    }
    return true;
}
export async function runCliWithExitFinalization(params) {
    const runtime = params.runtime ?? defaultRuntime;
    try {
        await params.run();
    }
    catch (error) {
        if (error instanceof ExitError) {
            if (!requestExitAfterOneShotOutput(runtime, error.code)) {
                throw error;
            }
        }
        else {
            await params.onError(error);
            requestExitAfterOneShotOutput(runtime, resolveProcessExitCode(1));
        }
    }
    finally {
        requestExitAfterSystemCaCliCompletion(runtime, {
            env: params.env,
            execArgv: params.execArgv,
            platform: params.platform,
        });
        flushExitAfterOneShotOutput(runtime, params.env, params.markers);
    }
}
/** Unwind an already-reported CLI outcome before shared cleanup and output draining. */
export function exitCliAfterOutput(runtime, exitCode) {
    if (runtime !== defaultRuntime) {
        runtime.exit(exitCode);
    }
    throw new ExitError(exitCode);
}
export function requestExitAfterOneShotOutput(runtime = defaultRuntime, exitCode) {
    if (runtime !== defaultRuntime) {
        return false;
    }
    requestedExitCode = exitCode ?? "process";
    return true;
}
function flushExitAfterOneShotOutput(runtime = defaultRuntime, env = process.env, markers = resolveVitestWorkerMarkers()) {
    const requestedCode = requestedExitCode;
    requestedExitCode = undefined;
    if (requestedCode === undefined || runtime !== defaultRuntime || isVitestWorker(env, markers)) {
        return;
    }
    const exit = () => runtime.exit(requestedCode === "process" ? resolveProcessExitCode() : requestedCode);
    let pendingStreams = 2;
    // A missing pipe callback must not leave a completed one-shot command alive forever.
    const fallback = setTimeout(exit, ONE_SHOT_EXIT_DRAIN_TIMEOUT_MS);
    fallback.unref();
    const drain = (stream) => {
        stream.write("", () => {
            pendingStreams -= 1;
            if (pendingStreams === 0) {
                clearTimeout(fallback);
                setImmediate(exit);
            }
        });
    };
    drain(process.stdout);
    drain(process.stderr);
}
