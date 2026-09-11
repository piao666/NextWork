/**
 * Builds the operator-facing effective inventory for the current tool surface:
 * runtime-compatible tools plus warnings for tools quarantined by schema
 * policy, with plugin/channel ownership preserved.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getActivePluginRegistry } from "../plugins/runtime.js";
import { buildPluginToolMetadataKey, getPluginToolMeta } from "../plugins/tool-metadata.js";
import { getChannelAgentToolMeta } from "./channel-tools.js";
import { normalizeAgentRuntimeTools } from "./runtime-plan/tools.js";
import { filterRuntimeCompatibleTools, } from "./tool-schema-projection.js";
import { disambiguateEffectiveToolLabels, resolveEffectiveToolLabel, resolveEffectiveToolRawDescription, summarizeEffectiveToolDescription, } from "./tools-effective-inventory-shared.js";
// Tool metadata may be attached to the normalized tool or the raw fallback
// before schema projection. Check both so owner attribution survives cloning.
function resolveEffectiveToolSource(tool, fallbackTool) {
    const pluginMeta = getPluginToolMeta(tool) ?? (fallbackTool ? getPluginToolMeta(fallbackTool) : undefined);
    if (pluginMeta) {
        if (pluginMeta.mcp || pluginMeta.pluginId === "bundle-mcp") {
            return { source: "mcp", pluginId: pluginMeta.pluginId };
        }
        return { source: "plugin", pluginId: pluginMeta.pluginId };
    }
    const channelMeta = getChannelAgentToolMeta(tool) ??
        (fallbackTool ? getChannelAgentToolMeta(fallbackTool) : undefined);
    if (channelMeta) {
        return { source: "channel", channelId: channelMeta.channelId };
    }
    return { source: "core" };
}
// Unsupported-schema notices need owner context when available so operators know
// whether to disable a plugin/channel or fix core tool definitions.
function buildUnsupportedToolSchemaNotice(params) {
    const sourceTool = params.tool ?? params.fallbackTool;
    const source = sourceTool
        ? resolveEffectiveToolSource(sourceTool, params.fallbackTool)
        : { source: "core" };
    const owner = source.source === "plugin" && source.pluginId
        ? ` from plugin "${source.pluginId}"`
        : source.source === "channel" && source.channelId
            ? ` from channel "${source.channelId}"`
            : "";
    return {
        id: `unsupported-tool-schema:${params.diagnostic.toolName}`,
        severity: "warning",
        message: `Tool "${params.diagnostic.toolName}"${owner} has an unsupported runtime input schema (${params.diagnostic.violations.join(", ")}) and was quarantined before model projection. Fix or disable the owner, or remove the tool from active allowlists.`,
    };
}
function buildUnsupportedToolSchemaNotices(params) {
    return params.diagnostics.map((diagnostic) => buildUnsupportedToolSchemaNotice({
        diagnostic,
        tool: readMatchingTool(params.tools, diagnostic),
        fallbackTool: params.rawToolsByName.get(diagnostic.toolName),
    }));
}
function readMatchingTool(tools, diagnostic) {
    try {
        const tool = tools[diagnostic.toolIndex];
        return tool?.name === diagnostic.toolName ? tool : undefined;
    }
    catch {
        return undefined;
    }
}
// Raw tool arrays can contain getters/proxies from plugin boundaries. Read
// defensively; projection diagnostics handle the exact unreadable entry later.
export function buildReadableToolsByName(tools) {
    const toolsByName = new Map();
    let toolCount;
    try {
        toolCount = tools.length;
    }
    catch {
        return toolsByName;
    }
    for (let index = 0; index < toolCount; index += 1) {
        try {
            const tool = tools.at(index);
            if (tool) {
                toolsByName.set(tool.name, tool);
            }
        }
        catch {
            // Unreadable entries are reported by the schema projection diagnostics.
        }
    }
    return toolsByName;
}
/** Builds effective inventory entries from already runtime-compatible tools. */
function buildEffectiveToolInventoryEntries(tools, rawToolsByName = new Map()) {
    // Key metadata by plugin ownership and tool name so only the owning plugin can
    // project display/risk metadata for its own tool.
    const pluginToolMetadata = new Map((getActivePluginRegistry()?.toolMetadata ?? []).map((entry) => [
        buildPluginToolMetadataKey(entry.pluginId, entry.metadata.toolName),
        entry.metadata,
    ]));
    return disambiguateEffectiveToolLabels(tools
        .map((tool) => {
        const source = resolveEffectiveToolSource(tool, rawToolsByName.get(tool.name));
        const metadata = source.pluginId
            ? pluginToolMetadata.get(buildPluginToolMetadataKey(source.pluginId, tool.name))
            : undefined;
        return Object.assign({
            id: tool.name,
            label: normalizeOptionalString(metadata?.displayName) ?? resolveEffectiveToolLabel(tool),
            description: normalizeOptionalString(metadata?.description) ??
                summarizeEffectiveToolDescription(tool),
            rawDescription: normalizeOptionalString(metadata?.description) ??
                resolveEffectiveToolRawDescription(tool),
            ...(metadata?.risk ? { risk: metadata.risk } : {}),
            ...(metadata?.tags ? { tags: metadata.tags } : {}),
        }, source);
    })
        .toSorted((a, b) => a.label.localeCompare(b.label)), (entry) => entry.pluginId ?? entry.channelId ?? entry.id);
}
/** Normalizes tools, quarantines incompatible schemas, and returns inventory output. */
export function buildRuntimeCompatibleToolInventory(params) {
    const rawToolsByName = buildReadableToolsByName(params.tools);
    const preNormalizationDiagnostics = [];
    const normalizedTools = normalizeAgentRuntimeTools({
        tools: params.tools,
        provider: params.modelProvider ?? "",
        config: params.cfg,
        workspaceDir: params.workspaceDir,
        modelId: params.modelId,
        modelApi: params.modelApi ?? undefined,
        model: params.runtimeModel,
        onPreNormalizationSchemaDiagnostics: (diagnostics) => preNormalizationDiagnostics.push(...diagnostics),
    });
    const projection = filterRuntimeCompatibleTools(normalizedTools);
    const diagnostics = [...preNormalizationDiagnostics, ...projection.diagnostics];
    return {
        entries: buildEffectiveToolInventoryEntries(projection.tools, rawToolsByName),
        notices: buildUnsupportedToolSchemaNotices({
            diagnostics,
            tools: normalizedTools,
            rawToolsByName,
        }),
    };
}
