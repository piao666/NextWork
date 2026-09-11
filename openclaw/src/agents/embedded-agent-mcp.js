import { loadMergedBundleMcpConfig } from "./bundle-mcp-config.js";
/** Loads merged MCP server config for an embedded agent workspace. */
export function loadEmbeddedAgentMcpConfig(params) {
    const bundleMcp = loadMergedBundleMcpConfig({
        workspaceDir: params.workspaceDir,
        cfg: params.cfg,
        manifestRegistry: params.manifestRegistry,
        toolOverrides: params.toolOverrides,
    });
    return {
        mcpServers: bundleMcp.config.mcpServers,
        diagnostics: bundleMcp.diagnostics,
        prepareDataDirsByServer: bundleMcp.prepareDataDirsByServer,
    };
}
