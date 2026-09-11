import { killProcessTree } from "../process/kill-tree.js";
import { spawnLspServerProcess } from "./agent-bundle-lsp-process.js";
import { loadEmbeddedAgentLspConfig } from "./embedded-agent-lsp.js";
export const defaultBundleLspRuntimeDependencies = {
    loadLspConfig: loadEmbeddedAgentLspConfig,
    spawnServerProcess: spawnLspServerProcess,
    killProcessTree,
};
