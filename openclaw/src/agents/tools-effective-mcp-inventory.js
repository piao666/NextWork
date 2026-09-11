import { getPluginToolMeta } from "../plugins/tool-metadata.js";
import { normalizeAgentRuntimeTools } from "./runtime-plan/tools.js";
import { filterRuntimeCompatibleTools, } from "./tool-schema-projection.js";
import { disambiguateEffectiveToolLabels, resolveEffectiveToolLabel, resolveEffectiveToolRawDescription, summarizeEffectiveToolDescription, } from "./tools-effective-inventory-shared.js";
const BUNDLE_MCP_PLUGIN_ID = "bundle-mcp";
// Runtime schema diagnostics become operator-facing notices on the effective
// inventory screen instead of silently hiding quarantined MCP tools.
function buildMcpUnsupportedToolSchemaNotice(diagnostic) {
    return {
        id: `unsupported-tool-schema:${diagnostic.toolName}`,
        severity: "warning",
        message: `Tool "${diagnostic.toolName}" from plugin "${BUNDLE_MCP_PLUGIN_ID}" has an unsupported runtime input schema (${diagnostic.violations.join(", ")}) and was quarantined before model projection. Fix or disable the owner, or remove the tool from active allowlists.`,
    };
}
function buildMcpToolInventoryEntries(tools) {
    return disambiguateEffectiveToolLabels(tools
        .map((tool) => {
        const mcp = getPluginToolMeta(tool)?.mcp;
        return {
            id: tool.name,
            label: resolveEffectiveToolLabel(tool),
            description: summarizeEffectiveToolDescription(tool),
            rawDescription: resolveEffectiveToolRawDescription(tool) || summarizeEffectiveToolDescription(tool),
            source: "mcp",
            pluginId: BUNDLE_MCP_PLUGIN_ID,
            ...(mcp
                ? {
                    mcpServer: mcp.serverName,
                    mcpToolName: mcp.toolName,
                    ...(mcp.deniedBySession ? { deniedBySession: true } : {}),
                }
                : {}),
        };
    })
        .toSorted((a, b) => a.label.localeCompare(b.label)), (entry) => entry.pluginId ?? entry.id);
}
/** Builds the runtime-compatible MCP tool inventory and quarantine notices. */
export function buildRuntimeCompatibleMcpToolInventory(params) {
    const preNormalizationDiagnostics = [];
    const normalizedTools = normalizeAgentRuntimeTools({
        tools: params.tools,
        provider: params.modelProvider ?? "",
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        modelId: params.modelId,
        modelApi: params.modelApi ?? undefined,
        model: params.runtimeModel,
        allowProviderRuntimePluginLoad: false,
        onPreNormalizationSchemaDiagnostics: (diagnostics) => preNormalizationDiagnostics.push(...diagnostics),
    });
    const projection = filterRuntimeCompatibleTools(normalizedTools);
    const diagnostics = [...preNormalizationDiagnostics, ...projection.diagnostics];
    return {
        entries: buildMcpToolInventoryEntries(projection.tools),
        notices: diagnostics.map(buildMcpUnsupportedToolSchemaNotice),
    };
}
