import { sanitizeForLog } from "../../../../packages/terminal-core/src/ansi.js";
import { listAgentIds, resolveAgentConfig, resolveAgentDir, resolveAgentWorkspaceDir, } from "../../../agents/agent-scope.js";
import { createOpenClawCodingTools } from "../../../agents/agent-tools.js";
import { resolveModelAsync } from "../../../agents/embedded-agent-runner/model.js";
import { normalizeAgentRuntimeTools } from "../../../agents/runtime-plan/tools.js";
import { filterRuntimeCompatibleTools, } from "../../../agents/tool-schema-projection.js";
// Doctor warnings for active tools whose schemas cannot be projected to the selected runtime.
import { buildReadableToolsByName } from "../../../agents/tools-effective-inventory-build.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import { extractModelCompat } from "../../../plugins/provider-model-compat.js";
import { getPluginToolMeta } from "../../../plugins/tool-metadata.js";
import { resolveDoctorPrimaryModelRef } from "./primary-model-ref.js";
async function resolveRuntimeModelContext(params) {
    // Doctor diagnostics resolve static transport facts without publishing a live agent generation.
    const resolution = await resolveModelAsync(params.provider, params.modelId, params.agentDir, params.cfg, {
        agentId: params.agentId,
        workspaceDir: params.workspaceDir,
        skipAgentDiscovery: true,
        allowBundledStaticCatalogFallback: true,
        preferBundledStaticCatalogTransport: true,
    });
    const model = resolution.model;
    if (!model) {
        return {};
    }
    return {
        modelApi: model.api,
        model,
        modelCompat: extractModelCompat(model),
        ...(typeof model.contextWindow === "number"
            ? { modelContextWindowTokens: model.contextWindow }
            : {}),
    };
}
function formatDiagnostic(params) {
    const plugin = params.pluginId ? ` from plugin "${params.pluginId}"` : "";
    return sanitizeForLog(`- agents.${params.agentId}: active tool "${params.diagnostic.toolName}"${plugin} has unsupported runtime input schema (${params.diagnostic.violations.join(", ")}). OpenClaw will quarantine this tool at runtime; fix or disable the plugin, or remove the tool from active allowlists.`);
}
function readToolByIndex(tools, index) {
    try {
        return tools[index];
    }
    catch {
        return undefined;
    }
}
function readPluginId(tool) {
    try {
        return tool ? getPluginToolMeta(tool)?.pluginId : undefined;
    }
    catch {
        return undefined;
    }
}
/** Collect per-agent warnings for active plugin tools rejected by runtime schema projection. */
export async function collectActiveToolSchemaProjectionWarnings(params) {
    if (params.cfg.plugins?.enabled === false) {
        return [];
    }
    const env = params.env ?? process.env;
    const warnings = [];
    for (const agentId of listAgentIds(params.cfg)) {
        const agentConfig = resolveAgentConfig(params.cfg, agentId);
        const agentDir = resolveAgentDir(params.cfg, agentId, env);
        const workspaceDir = resolveAgentWorkspaceDir(params.cfg, agentId, env);
        const collectForAgent = async () => {
            const agentWarnings = [];
            const modelRef = resolveDoctorPrimaryModelRef(params.cfg, agentConfig?.model);
            let runtimeModelContext = {};
            try {
                runtimeModelContext = await resolveRuntimeModelContext({
                    cfg: params.cfg,
                    agentId,
                    agentDir,
                    workspaceDir,
                    provider: modelRef.provider,
                    modelId: modelRef.model,
                });
            }
            catch (error) {
                agentWarnings.push(sanitizeForLog(`- agents.${agentId}: active tool schema validation could not resolve the runtime model context (${formatErrorMessage(error)}). Fix provider/model loading errors before relying on assistant tool startup.`));
            }
            let tools;
            try {
                tools = createOpenClawCodingTools({
                    agentId,
                    agentDir,
                    workspaceDir,
                    config: params.cfg,
                    modelProvider: modelRef.provider,
                    modelId: modelRef.model,
                    modelApi: runtimeModelContext.modelApi,
                    modelCompat: runtimeModelContext.modelCompat,
                    modelContextWindowTokens: runtimeModelContext.modelContextWindowTokens,
                    allowGatewaySubagentBinding: true,
                });
            }
            catch (error) {
                agentWarnings.push(sanitizeForLog(`- agents.${agentId}: active tool schema validation could not load the runtime tool set (${formatErrorMessage(error)}). Fix plugin loading errors before relying on assistant tool startup.`));
                return agentWarnings;
            }
            const rawToolsByName = buildReadableToolsByName(tools);
            const preNormalizationDiagnostics = [];
            let normalizedTools;
            try {
                normalizedTools = normalizeAgentRuntimeTools({
                    tools,
                    provider: modelRef.provider,
                    config: params.cfg,
                    workspaceDir,
                    env,
                    modelId: modelRef.model,
                    modelApi: runtimeModelContext.modelApi,
                    model: runtimeModelContext.model,
                    onPreNormalizationSchemaDiagnostics: (diagnostics) => preNormalizationDiagnostics.push(...diagnostics),
                });
            }
            catch (error) {
                agentWarnings.push(sanitizeForLog(`- agents.${agentId}: active tool schema validation could not normalize the runtime tool set (${formatErrorMessage(error)}). Fix provider/plugin loading errors before relying on assistant tool startup.`));
                return agentWarnings;
            }
            for (const diagnostic of preNormalizationDiagnostics) {
                const rawTool = rawToolsByName.get(diagnostic.toolName);
                const pluginId = readPluginId(rawTool);
                agentWarnings.push(formatDiagnostic({
                    agentId,
                    diagnostic,
                    ...(pluginId ? { pluginId } : {}),
                }));
            }
            const projection = filterRuntimeCompatibleTools(normalizedTools);
            for (const diagnostic of projection.diagnostics) {
                const tool = readToolByIndex(normalizedTools, diagnostic.toolIndex);
                const rawTool = rawToolsByName.get(diagnostic.toolName);
                const pluginId = readPluginId(tool) ?? readPluginId(rawTool);
                agentWarnings.push(formatDiagnostic({
                    agentId,
                    diagnostic,
                    ...(pluginId ? { pluginId } : {}),
                }));
            }
            return agentWarnings;
        };
        warnings.push(...(params.runWithPluginMetadataSnapshot
            ? await params.runWithPluginMetadataSnapshot({ config: params.cfg, workspaceDir }, collectForAgent)
            : await collectForAgent()));
    }
    return warnings;
}
