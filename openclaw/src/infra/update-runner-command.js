import { runCommandWithTimeout } from "../process/exec.js";
import { trimLogTail } from "./restart-sentinel.js";
import { createGlobalInstallEnv } from "./update-global.js";
export const UPDATE_RUNNER_TIMEOUT_MS = 20 * 60000;
export const MAX_LOG_CHARS = 8000;
function mergeCommandEnvironments(baseEnv, overrideEnv) {
    if (!baseEnv) {
        return overrideEnv;
    }
    if (!overrideEnv) {
        return baseEnv;
    }
    return { ...baseEnv, ...overrideEnv };
}
export async function runStep(opts) {
    const { runCommand, name, argv, cwd, timeoutMs, env, progress, stepIndex, totalSteps } = opts;
    const command = argv.join(" ");
    const stepInfo = { name, command, index: stepIndex, total: totalSteps };
    progress?.onStepStart?.(stepInfo);
    const started = Date.now();
    const result = await runCommand(argv, { cwd, timeoutMs, env });
    const durationMs = Date.now() - started;
    const stderrTail = trimLogTail(result.stderr, MAX_LOG_CHARS);
    progress?.onStepComplete?.({
        ...stepInfo,
        durationMs,
        exitCode: result.code,
        stderrTail,
        signal: result.signal,
        killed: result.killed,
        termination: result.termination,
    });
    const stepResult = {
        name,
        command,
        cwd,
        durationMs,
        exitCode: result.code,
        stdoutTail: trimLogTail(result.stdout, MAX_LOG_CHARS),
        stderrTail,
        signal: result.signal,
        killed: result.killed,
        termination: result.termination,
    };
    opts.results?.push(stepResult);
    return stepResult;
}
export function normalizeFallbackFailureReason(stepName) {
    switch (stepName) {
        case "global update":
        case "global update (omit optional)":
        case "global install stage":
        case "global install verify":
        case "global install swap":
            return "global-install-failed";
        case "openclaw doctor":
            return "doctor-failed";
        case "ui:build (post-doctor repair)":
            return "ui-build-failed";
        default:
            return "unexpected-error";
    }
}
export async function buildUpdateCommandRunner(runCommand) {
    const defaultCommandEnv = await createGlobalInstallEnv();
    if (runCommand) {
        return { defaultCommandEnv, runCommand };
    }
    return {
        defaultCommandEnv,
        runCommand: async (argv, options) => await runCommandWithTimeout(argv, {
            ...options,
            env: mergeCommandEnvironments(defaultCommandEnv, options.env),
            // Package-manager trees must not outlive a timed-out updater.
            killProcessTree: true,
        }),
    };
}
