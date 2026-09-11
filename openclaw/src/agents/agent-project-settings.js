import { buildEmbeddedAgentSettingsSnapshot, loadEnabledBundleAgentSettingsSnapshot, resolveEmbeddedAgentProjectSettingsPolicy, } from "./agent-project-settings-snapshot.js";
import { applyAgentCompactionSettingsFromConfig } from "./agent-settings.js";
import { SettingsManager } from "./sessions/index.js";
function createEmbeddedAgentSettingsManager(params) {
    const fileSettingsManager = SettingsManager.create(params.cwd, params.agentDir);
    const policy = resolveEmbeddedAgentProjectSettingsPolicy(params.cfg);
    const pluginSettings = loadEnabledBundleAgentSettingsSnapshot({
        cwd: params.cwd,
        cfg: params.cfg,
        pluginMetadataSnapshot: params.pluginMetadataSnapshot,
    });
    const hasPluginSettings = Object.keys(pluginSettings).length > 0;
    if (policy === "trusted" && !hasPluginSettings) {
        return fileSettingsManager;
    }
    const settings = buildEmbeddedAgentSettingsSnapshot({
        globalSettings: fileSettingsManager.getGlobalSettings(),
        pluginSettings,
        projectSettings: fileSettingsManager.getProjectSettings(),
        policy,
    });
    return SettingsManager.inMemory(settings);
}
function createRuntimeEmbeddedAgentSettingsManager(settingsManager) {
    return SettingsManager.inMemory(buildEmbeddedAgentSettingsSnapshot({
        globalSettings: settingsManager.getGlobalSettings(),
        pluginSettings: {},
        projectSettings: settingsManager.getProjectSettings(),
        policy: "trusted",
    }));
}
/** Creates the runtime SettingsManager with project/plugin settings and compaction overrides. */
export function createPreparedEmbeddedAgentSettingsManager(params) {
    const settingsManager = createRuntimeEmbeddedAgentSettingsManager(createEmbeddedAgentSettingsManager(params));
    applyAgentCompactionSettingsFromConfig({
        settingsManager,
        cfg: params.cfg,
        contextTokenBudget: params.contextTokenBudget,
    });
    // Disable the session runtime auto-retry. OpenClaw has its own comprehensive
    // retry layer (failover rotation, auth profile rotation, empty-error retry,
    // thinking-level fallback) in run.ts. Having both layers active creates a
    // double-retry that can replay failed tool calls in an unbounded loop (#73781).
    settingsManager.setRetryEnabled(false);
    return settingsManager;
}
