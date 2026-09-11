import { copyCodeModeControlToolIdentity } from "../../code-mode-control-tools.js";
import { copyInternalToolExecutionPreparer } from "../../runtime/internal-hooks.js";
/** Wrap a ToolDefinition into an AgentTool for the core runtime. */
export function wrapToolDefinition(definition, ctxFactory) {
    const tool = {
        name: definition.name,
        label: definition.label,
        ...(definition.hideFromChannelProgress === true ? { hideFromChannelProgress: true } : {}),
        ...(definition.resultContentSource
            ? { resultContentSource: definition.resultContentSource }
            : {}),
        description: definition.description,
        parameters: definition.parameters,
        ...(definition.outputSchema ? { outputSchema: definition.outputSchema } : {}),
        prepareArguments: definition.prepareArguments,
        executionMode: definition.executionMode,
        execute: (toolCallId, params, signal, onUpdate) => definition.execute(toolCallId, params, signal, onUpdate, ctxFactory?.()),
    };
    copyCodeModeControlToolIdentity(definition, tool);
    return copyInternalToolExecutionPreparer(definition, tool);
}
/** Wrap multiple ToolDefinitions into AgentTools for the core runtime. */
export function wrapToolDefinitions(definitions, ctxFactory) {
    return definitions.map((definition) => wrapToolDefinition(definition, ctxFactory));
}
/**
 * Synthesize a minimal ToolDefinition from an AgentTool.
 *
 * This keeps AgentSession's internal registry definition-first even when a caller
 * provides plain AgentTool overrides that do not include prompt metadata or renderers.
 */
export function createToolDefinitionFromAgentTool(tool) {
    const definition = {
        name: tool.name,
        label: tool.label,
        ...(tool.hideFromChannelProgress === true ? { hideFromChannelProgress: true } : {}),
        ...(tool.resultContentSource ? { resultContentSource: tool.resultContentSource } : {}),
        description: tool.description,
        parameters: tool.parameters,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        prepareArguments: tool.prepareArguments,
        executionMode: tool.executionMode,
        execute: async (toolCallId, params, signal, onUpdate) => tool.execute(toolCallId, params, signal, onUpdate),
    };
    copyCodeModeControlToolIdentity(tool, definition);
    return copyInternalToolExecutionPreparer(tool, definition);
}
