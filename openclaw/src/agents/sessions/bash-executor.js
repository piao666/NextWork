/**
 * Bash command execution with streaming support and cancellation.
 *
 * This module provides a unified bash execution implementation used by:
 * - AgentSession.executeBash() for interactive and RPC modes
 * - Direct calls from modes that need bash execution
 */
import { createStreamingBinaryOutputSanitizer } from "../shell-utils.js";
import { OutputAccumulator } from "./tools/output-accumulator.js";
// ============================================================================
// Implementation
// ============================================================================
/**
 * Execute a bash command using custom BashOperations.
 * Used for remote execution (SSH, containers, etc.).
 */
export async function executeBashWithOperations(command, cwd, operations, options) {
    const output = new OutputAccumulator({
        tempFilePrefix: "openclaw-bash",
        createTextTransform: () => {
            const sanitizeOutput = createStreamingBinaryOutputSanitizer();
            return (text) => sanitizeOutput(text).replace(/\r/g, "");
        },
    });
    const onData = (data, stream) => {
        const text = output.append(data, stream);
        options?.onChunk?.(text);
    };
    const finalizeOutput = async () => {
        const finalText = output.finish();
        const snapshot = output.snapshot({ persistIfTruncated: true });
        try {
            if (finalText) {
                options?.onChunk?.(finalText);
            }
            return snapshot;
        }
        finally {
            await output.closeTempFile();
        }
    };
    const buildResult = async (exitCode, cancelled) => {
        const snapshot = await finalizeOutput();
        return {
            output: snapshot.content,
            exitCode: cancelled ? undefined : exitCode,
            cancelled,
            truncated: snapshot.truncation.truncated,
            fullOutputPath: snapshot.fullOutputPath,
        };
    };
    let result;
    try {
        result = await operations.exec(command, cwd, {
            onData,
            signal: options?.signal,
        });
    }
    catch (err) {
        if (options?.signal?.aborted) {
            return await buildResult(undefined, true);
        }
        await finalizeOutput();
        throw err;
    }
    const cancelled = options?.signal?.aborted ?? false;
    return await buildResult(result.exitCode ?? undefined, cancelled);
}
