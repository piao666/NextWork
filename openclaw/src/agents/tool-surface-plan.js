import { getActiveAgentRingZeroTools } from "./agent-tools.ring-zero-context.js";
import { applyCodeModeCatalog, isCodeModeEngagedForModel, resolveCodeModeConfig, } from "./code-mode.js";
import { normalizeToolPolicyName } from "./tool-policy-shared.js";
import { resolveAgentToolSearchRuntimeConfig } from "./tool-search-runtime-config.js";
import { applyToolSchemaDirectoryCatalog, applyToolSearchCatalog, resolveToolSearchConfig, } from "./tool-search.js";
export function resolveAgentToolSurfacePlan(params) {
    const codeModeConfig = resolveCodeModeConfig(params.config, params.agentId, params.modelProvider && params.modelId
        ? { provider: params.modelProvider, modelId: params.modelId }
        : undefined);
    codeModeConfig.enabled = params.codeModeOverride ?? codeModeConfig.enabled;
    const toolSearchRuntimeConfig = resolveAgentToolSearchRuntimeConfig({
        config: params.config,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        forceDirectMessageTool: params.forceDirectMessageTool,
    });
    const toolSearchConfig = resolveToolSearchConfig(toolSearchRuntimeConfig);
    const toolsAvailable = params.toolsEnabled &&
        getActiveAgentRingZeroTools().length === 0 &&
        params.disableTools !== true &&
        !params.isRawModelRun &&
        params.toolsAllow?.length !== 0 &&
        // Completion-private replies must never expose catalog controls that can
        // invoke tools beyond their single directly visible message capability.
        !(params.forceDirectMessageTool &&
            params.toolsAllow?.length === 1 &&
            normalizeToolPolicyName(params.toolsAllow[0] ?? "") === "message");
    const codeModeControlsEnabled = toolsAvailable &&
        params.forceDirectTools !== true &&
        // Restart recovery continues one provider turn. Keep its original control
        // schema even when the reloaded config disables Code Mode for new turns.
        (params.forceCodeModeControls === true ||
            isCodeModeEngagedForModel(codeModeConfig, params.model));
    const toolSearchControlsEnabled = toolsAvailable &&
        params.forceDirectTools !== true &&
        !codeModeControlsEnabled &&
        toolSearchConfig.enabled;
    return {
        codeModeControlsEnabled,
        toolSearchControlsEnabled,
        toolSearchConfig,
        toolSearchRuntimeConfig,
    };
}
export function applyAgentToolSurfaceCatalog({ codeModeControlsEnabled, toolSearchConfig, toolSearchRuntimeConfig, forceDirectMessageTool, ...catalogParams }) {
    // When the message tool is the only reply path it must stay directly visible
    // in every search mode; a hidden delivery tool can leave the run mute.
    const directToolNames = forceDirectMessageTool ? ["message"] : [];
    if (codeModeControlsEnabled) {
        return applyCodeModeCatalog({
            ...catalogParams,
            config: catalogParams.config,
            directToolNames,
        });
    }
    const applyCatalog = toolSearchConfig.mode === "directory"
        ? applyToolSchemaDirectoryCatalog
        : applyToolSearchCatalog;
    return applyCatalog({
        ...catalogParams,
        config: toolSearchRuntimeConfig,
        directToolNames,
    });
}
