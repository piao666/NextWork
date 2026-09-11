import { handleToolExecutionEnd, handleToolExecutionStart, } from "./embedded-agent-subscribe.handlers.tools.js";
import { buildToolLifecycleErrorResult } from "./embedded-agent-tool-results.js";
import { registerToolEffectReceipt } from "./tool-effect-receipt.js";
import { consumeTrustedToolNoStartError } from "./tool-result-error.js";
export function createEmbeddedToolLifecycleRunner(ctx) {
    return async (toolParams) => {
        await handleToolExecutionStart(ctx, {
            type: "tool_execution_start",
            toolName: toolParams.toolName,
            toolCallId: toolParams.toolCallId,
            args: toolParams.args,
            replaySafe: toolParams.replaySafe,
            hideFromChannelProgress: toolParams.hideFromChannelProgress,
            lifecycleProvenance: "nested",
        }); // SAFETY: internal nested lifecycle event uses the handler's closed shape.
        let executionStarted = false;
        const onImplementationStart = () => {
            executionStarted = true;
        };
        let completedResult;
        try {
            completedResult = await toolParams.execute(onImplementationStart);
        }
        catch (error) {
            const trustedNoStart = consumeTrustedToolNoStartError(error);
            const result = buildToolLifecycleErrorResult(error);
            const terminal = await finishToolLifecycle(ctx, toolParams, {
                executionStarted,
                isError: true,
                result,
            });
            const effectReceipt = trustedNoStart
                ? { state: "not_started" }
                : terminal.effectReceipt;
            await notifyTerminal(toolParams.onTerminal, { ...terminal, effectReceipt });
            throw registerToolEffectReceipt(error, effectReceipt);
        }
        const terminal = await finishToolLifecycle(ctx, toolParams, {
            executionStarted,
            isError: false,
            result: completedResult,
        });
        await notifyTerminal(toolParams.onTerminal, terminal);
        return registerToolEffectReceipt(completedResult, terminal.effectReceipt);
    };
}
async function finishToolLifecycle(ctx, toolParams, outcome) {
    const terminal = await handleToolExecutionEnd(ctx, {
        type: "tool_execution_end",
        toolName: toolParams.toolName,
        toolCallId: toolParams.toolCallId,
        isError: outcome.isError,
        executionStarted: outcome.executionStarted,
        result: outcome.result,
        hideFromChannelProgress: toolParams.hideFromChannelProgress,
    }); // SAFETY: internal nested lifecycle event uses the handler's closed shape.
    return {
        result: outcome.result,
        isError: terminal.isError,
        executedArguments: terminal.executedArguments ?? toolParams.args,
        effectReceipt: terminal.effectReceipt,
    };
}
async function notifyTerminal(callback, terminal) {
    try {
        await callback?.(terminal);
    }
    catch (error) {
        throw registerToolEffectReceipt(error, terminal.effectReceipt);
    }
}
