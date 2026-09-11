import { createCommandError } from "../process/command-error.js";
import { runCommandBuffered, runCommandWithTimeout } from "../process/exec.js";
export const GIT_TIMEOUT_MS = 120000;
export async function executeGitCommand(cwd, args, options = {}) {
    const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
    const result = await runCommandWithTimeout(["git", "-C", cwd, ...args], {
        timeoutMs,
        env: options.env,
        input: options.input,
        signal: options.signal,
    });
    return { ...result, timeoutMs };
}
export function createGitCommandError(command, result) {
    // Buffered Git uses the fixed default; text results carry their applied budget.
    const error = createCommandError(command, result, {
        timeoutMs: result.timeoutMs ?? GIT_TIMEOUT_MS,
    });
    if (result.termination === "timeout") {
        error.message += "\nCheck repository access and disk space.";
    }
    return error;
}
export async function requireGitCommand(cwd, args, options = {}) {
    const result = await executeGitCommand(cwd, args, options);
    if (result.code !== 0) {
        throw createGitCommandError(`git ${args.join(" ")}`, result);
    }
    return result.stdout.trim();
}
export async function requireGitCommandRaw(cwd, args, options = {}) {
    const result = await executeGitCommand(cwd, args, options);
    if (result.code !== 0) {
        throw createGitCommandError(`git ${args.join(" ")}`, result);
    }
    return result.stdout;
}
export async function requireGitCommandBuffer(cwd, args, options = {}) {
    const result = await runCommandBuffered(["git", "-C", cwd, ...args], {
        timeoutMs: GIT_TIMEOUT_MS,
        env: options.env,
        input: options.input,
        ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    });
    if (result.code !== 0) {
        throw createGitCommandError(`git ${args.join(" ")}`, result);
    }
    return result.stdout;
}
