/** Builds embedded-agent settings snapshots from global, bundle, and project settings. */
import path from "node:path";
import { applyMergePatch } from "../config/merge-patch.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { readBundleJsonObject } from "../plugins/bundle-config-shared.js";
import { normalizePluginsConfigWithResolver, resolvePolicyPluginActivationState, } from "../plugins/config-policy.js";
import { getPluginMetadataSnapshotCache, withPluginCache } from "../plugins/plugin-cache.js";
import { loadPluginMetadataSnapshot, } from "../plugins/plugin-metadata-snapshot.js";
import { loadEmbeddedAgentMcpConfig } from "./embedded-agent-mcp.js";
const log = createSubsystemLogger("embedded-agent-settings");
// Embedded-agent settings snapshot assembly. Global settings merge with enabled
// bundle settings and optional project settings, with shell execution fields
// sanitized unless the project policy is explicitly trusted.
const DEFAULT_EMBEDDED_AGENT_PROJECT_SETTINGS_POLICY = "sanitize";
const SANITIZED_PROJECT_AGENT_KEYS = ["shellPath", "shellCommandPrefix"];
function sanitizeAgentSettingsSnapshot(settings) {
    const sanitized = { ...settings };
    // Never allow plugin or workspace-local settings to override shell execution behavior.
    for (const key of SANITIZED_PROJECT_AGENT_KEYS) {
        delete sanitized[key];
    }
    return sanitized;
}
function sanitizeProjectSettings(settings) {
    return sanitizeAgentSettingsSnapshot(settings);
}
function loadBundleSettingsFile(params) {
    const absolutePath = path.join(params.rootDir, params.relativePath);
    const result = readBundleJsonObject({
        rootDir: params.rootDir,
        relativePath: params.relativePath,
        // Unsafe paths skip the bundle rather than weaken the plugin root boundary.
        onOpenFailure: () => ({ ok: false, error: "skipping unsafe bundle settings file" }),
    });
    if (!result.ok) {
        log.warn(`${result.error}: ${absolutePath}`);
        return null;
    }
    return sanitizeAgentSettingsSnapshot(result.raw);
}
/**
 * Load and merge settings contributed by enabled bundle plugins for one
 * embedded-agent workspace.
 */
export function loadEnabledBundleAgentSettingsSnapshot(params) {
    const workspaceDir = params.cwd.trim();
    if (!workspaceDir) {
        return {};
    }
    const config = params.cfg ?? {};
    const env = params.env ?? process.env;
    const providedSnapshot = params.pluginMetadataSnapshot;
    const metadataSnapshot = providedSnapshot ??
        loadPluginMetadataSnapshot({
            workspaceDir,
            config,
            env,
        });
    return withPluginCache(getPluginMetadataSnapshotCache(metadataSnapshot), () => {
        const registry = metadataSnapshot.manifestRegistry;
        if (registry.plugins.length === 0) {
            return {};
        }
        const normalizedPlugins = normalizePluginsConfigWithResolver(config.plugins, metadataSnapshot.normalizePluginId);
        let snapshot = {};
        for (const record of registry.plugins) {
            const settingsFiles = record.settingsFiles ?? [];
            if (record.format !== "bundle" || settingsFiles.length === 0) {
                continue;
            }
            const activationState = resolvePolicyPluginActivationState({
                id: record.id,
                origin: record.origin,
                config: normalizedPlugins,
                rootConfig: config,
            });
            if (!activationState.activated) {
                continue;
            }
            for (const relativePath of settingsFiles) {
                const bundleSettings = loadBundleSettingsFile({
                    rootDir: record.rootDir,
                    relativePath,
                });
                if (!bundleSettings) {
                    continue;
                }
                snapshot = applyMergePatch(snapshot, bundleSettings);
            }
        }
        const embeddedAgentMcp = loadEmbeddedAgentMcpConfig({
            workspaceDir,
            cfg: config,
            manifestRegistry: metadataSnapshot.manifestRegistry,
        });
        for (const diagnostic of embeddedAgentMcp.diagnostics) {
            log.warn(`bundle MCP skipped for ${diagnostic.pluginId}: ${diagnostic.message}`);
        }
        if (Object.keys(embeddedAgentMcp.mcpServers).length > 0) {
            snapshot = applyMergePatch(snapshot, {
                mcpServers: embeddedAgentMcp.mcpServers,
            });
        }
        return snapshot;
    });
}
/** Resolves the configured project-settings trust policy for embedded agents. */
export function resolveEmbeddedAgentProjectSettingsPolicy(cfg) {
    const raw = cfg?.agents?.defaults?.embeddedAgent?.projectSettingsPolicy;
    if (raw === "trusted" || raw === "sanitize" || raw === "ignore") {
        return raw;
    }
    return DEFAULT_EMBEDDED_AGENT_PROJECT_SETTINGS_POLICY;
}
/** Merges global, plugin, and project settings according to the selected trust policy. */
export function buildEmbeddedAgentSettingsSnapshot(params) {
    const effectiveProjectSettings = params.policy === "ignore"
        ? {}
        : params.policy === "sanitize"
            ? sanitizeProjectSettings(params.projectSettings)
            : params.projectSettings;
    const withPluginSettings = applyMergePatch(params.globalSettings, sanitizeAgentSettingsSnapshot(params.pluginSettings ?? {}));
    return applyMergePatch(withPluginSettings, effectiveProjectSettings);
}
