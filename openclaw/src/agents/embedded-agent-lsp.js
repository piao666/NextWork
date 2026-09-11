import { loadEnabledBundleLspConfig } from "../plugins/bundle-lsp.js";
/** Resolve enabled embedded-agent LSP servers and diagnostics. */
export function loadEmbeddedAgentLspConfig(params) {
    const bundleLsp = loadEnabledBundleLspConfig({
        workspaceDir: params.workspaceDir,
        cfg: params.cfg,
        manifestRegistry: params.manifestRegistry,
    });
    // User-configured LSP servers could override bundle defaults here in the future.
    return {
        lspServers: { ...bundleLsp.config.lspServers },
        diagnostics: bundleLsp.diagnostics,
    };
}
