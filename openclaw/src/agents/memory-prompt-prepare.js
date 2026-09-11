import { prepareMemoryPromptSection, } from "../plugins/memory-state.js";
/** Prepare memory prompt state with the same normalized tool context used by assembly. */
export async function prepareAgentMemoryPrompt(params) {
    if (!params.enabled) {
        return undefined;
    }
    const availableTools = new Set([...params.toolNames, ...(params.capabilityToolNames ?? [])]
        .map((tool) => tool.trim().toLowerCase())
        .filter(Boolean));
    return prepareMemoryPromptSection({
        availableTools,
        citationsMode: params.citationsMode,
        agentId: params.agentId,
        agentSessionKey: params.agentSessionKey,
        sandboxed: params.sandboxed,
    });
}
