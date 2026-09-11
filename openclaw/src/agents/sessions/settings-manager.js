/**
 * Session settings manager.
 *
 * Loads and persists user/session defaults for models, transports, retry policy, UI, packages, and telemetry.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveIntegerOption } from "@openclaw/normalization-core/number-coercion";
import { asOptionalObjectRecord, isRecord } from "@openclaw/normalization-core/record-coerce";
import { mergeDeep } from "../../infra/deep-merge.js";
import { getAgentDir } from "../config.js";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS, parseHttpIdleTimeoutMs } from "./http-dispatcher.js";
import { FileSettingsStorage, InMemorySettingsStorage, SETTINGS_SCOPES, } from "./settings-storage.js";
export { FileSettingsStorage, InMemorySettingsStorage } from "./settings-storage.js";
/** Deep merge settings: project/overrides take precedence, nested objects merge recursively */
function deepMergeSettings(base, overrides) {
    return mergeDeep(base, overrides);
}
export class SettingsManager {
    storage;
    scopes;
    settings = {};
    // Non-persisted overrides layered above global/project settings for this manager.
    runtimeOverrides = {};
    writeQueue = Promise.resolve();
    errors;
    constructor(storage, scopes) {
        this.storage = storage;
        this.scopes = scopes;
        this.errors = SETTINGS_SCOPES.flatMap((scope) => {
            const error = scopes[scope].loadError;
            return error ? [{ scope, error }] : [];
        });
        this.recomputeSettings();
    }
    /** Create a SettingsManager that loads from files */
    static create(cwd, agentDir = getAgentDir()) {
        const storage = new FileSettingsStorage(cwd, agentDir);
        return SettingsManager.fromStorage(storage);
    }
    /** Create a SettingsManager from an arbitrary storage backend */
    static fromStorage(storage) {
        return new SettingsManager(storage, {
            global: SettingsManager.loadScope(storage, "global"),
            project: SettingsManager.loadScope(storage, "project"),
        });
    }
    /** Create an in-memory SettingsManager (no file I/O) */
    static inMemory(settings = {}) {
        const storage = new InMemorySettingsStorage();
        const initialSettings = SettingsManager.migrateSettings(structuredClone(settings));
        storage.withLock("global", () => JSON.stringify(initialSettings, null, 2));
        return SettingsManager.fromStorage(storage);
    }
    static loadScope(storage, scope) {
        let content;
        try {
            if (storage.readSettingsScope) {
                content = storage.readSettingsScope(scope);
            }
            else {
                storage.withLock(scope, (current) => {
                    content = current;
                    return undefined;
                });
            }
            const settings = content
                ? SettingsManager.migrateSettings(JSON.parse(content))
                : {};
            return SettingsManager.createScopeState(settings);
        }
        catch (error) {
            return SettingsManager.createScopeState({}, error);
        }
    }
    static createScopeState(settings, loadError = null) {
        return {
            settings,
            modified: new Map(),
            loadError,
        };
    }
    /** Migrate old settings format to new format */
    static migrateSettings(settings) {
        // Migrate queueMode -> steeringMode
        if ("queueMode" in settings && !("steeringMode" in settings)) {
            settings.steeringMode = settings.queueMode;
            delete settings.queueMode;
        }
        // Migrate legacy websockets boolean -> transport enum
        if (!("transport" in settings) && typeof settings.websockets === "boolean") {
            settings.transport = settings.websockets ? "websocket" : "sse";
            delete settings.websockets;
        }
        // Migrate old skills object format to new array format
        if (isRecord(settings.skills)) {
            const skillsSettings = settings.skills;
            if (skillsSettings.enableSkillCommands !== undefined &&
                settings.enableSkillCommands === undefined) {
                settings.enableSkillCommands = skillsSettings.enableSkillCommands;
            }
            if (Array.isArray(skillsSettings.customDirectories) &&
                skillsSettings.customDirectories.length > 0) {
                settings.skills = skillsSettings.customDirectories;
            }
            else {
                delete settings.skills;
            }
        }
        // Migrate retry.maxDelayMs -> retry.provider.maxRetryDelayMs
        if (isRecord(settings.retry)) {
            const retrySettings = settings.retry;
            const providerSettings = asOptionalObjectRecord(retrySettings.provider);
            if (typeof retrySettings.maxDelayMs === "number" &&
                providerSettings?.maxRetryDelayMs == null) {
                retrySettings.provider = {
                    ...providerSettings,
                    maxRetryDelayMs: retrySettings.maxDelayMs,
                };
            }
            delete retrySettings.maxDelayMs;
        }
        return settings;
    }
    getGlobalSettings() {
        return structuredClone(this.scopes.global.settings);
    }
    getProjectSettings() {
        return structuredClone(this.scopes.project.settings);
    }
    recomputeSettings() {
        this.settings = deepMergeSettings(deepMergeSettings(this.scopes.global.settings, this.scopes.project.settings), this.runtimeOverrides);
    }
    async reload() {
        await this.writeQueue;
        for (const scope of SETTINGS_SCOPES) {
            const state = this.scopes[scope];
            const loaded = SettingsManager.loadScope(this.storage, scope);
            if (loaded.loadError) {
                state.loadError = loaded.loadError;
                this.recordError(scope, loaded.loadError);
            }
            else {
                state.settings = loaded.settings;
                state.loadError = null;
            }
            state.modified.clear();
        }
        this.recomputeSettings();
    }
    /** Apply non-persisted overrides on top of global/project settings. */
    applyOverrides(overrides) {
        this.runtimeOverrides = deepMergeSettings(this.runtimeOverrides, overrides);
        this.recomputeSettings();
    }
    markModified(scope, field, nestedKey) {
        const state = this.scopes[scope];
        const existing = state.modified.get(field);
        if (!nestedKey || existing === null) {
            state.modified.set(field, null);
            return;
        }
        const nestedFields = existing ?? new Set();
        nestedFields.add(nestedKey);
        state.modified.set(field, nestedFields);
    }
    recordError(scope, error) {
        const normalizedError = error instanceof Error ? error : new Error(String(error));
        this.errors.push({ scope, error: normalizedError });
    }
    enqueueWrite(scope, task) {
        this.writeQueue = this.writeQueue
            .then(() => {
            task();
            this.scopes[scope].modified.clear();
        })
            .catch((error) => {
            this.recordError(scope, error);
        });
    }
    persistScopedSettings(scope, snapshotSettings, modified) {
        this.storage.withLock(scope, (current) => {
            const currentFileSettings = current
                ? SettingsManager.migrateSettings(JSON.parse(current))
                : {};
            const mergedSettings = { ...currentFileSettings };
            for (const [field, nestedModified] of modified) {
                const value = snapshotSettings[field];
                if (nestedModified && typeof value === "object" && value !== null) {
                    const baseNested = currentFileSettings[field] ?? {};
                    const inMemoryNested = value;
                    const mergedNested = { ...baseNested };
                    for (const nestedKey of nestedModified) {
                        mergedNested[nestedKey] = inMemoryNested[nestedKey];
                    }
                    mergedSettings[field] = mergedNested;
                }
                else {
                    mergedSettings[field] = value;
                }
            }
            return JSON.stringify(mergedSettings, null, 2);
        });
    }
    save(scope) {
        this.recomputeSettings();
        const state = this.scopes[scope];
        if (state.loadError) {
            return;
        }
        const snapshotSettings = structuredClone(state.settings);
        const modified = new Map([...state.modified].map(([field, nested]) => [field, nested && new Set(nested)]));
        this.enqueueWrite(scope, () => {
            this.persistScopedSettings(scope, snapshotSettings, modified);
        });
    }
    setScopedSetting(scope, field, value) {
        this.scopes[scope].settings[field] = scope === "project" ? structuredClone(value) : value;
        this.markModified(scope, field);
        this.save(scope);
    }
    setGlobalNestedSetting(field, nestedField, value) {
        const current = this.scopes.global.settings[field];
        const nested = isRecord(current) ? { ...current } : {};
        nested[nestedField] = value;
        this.scopes.global.settings[field] = nested;
        this.markModified("global", field, nestedField);
        this.save("global");
    }
    async flush() {
        await this.writeQueue;
    }
    drainErrors() {
        const drained = [...this.errors];
        this.errors = [];
        return drained;
    }
    getLastChangelogVersion() {
        return this.settings.lastChangelogVersion;
    }
    setLastChangelogVersion(version) {
        this.setScopedSetting("global", "lastChangelogVersion", version);
    }
    getSessionDir() {
        const sessionDir = this.settings.sessionDir;
        if (!sessionDir) {
            return sessionDir;
        }
        return sessionDir === "~"
            ? homedir()
            : sessionDir.startsWith("~/")
                ? join(homedir(), sessionDir.slice(2))
                : sessionDir;
    }
    getDefaultProvider() {
        return this.settings.defaultProvider;
    }
    getDefaultModel() {
        return this.settings.defaultModel;
    }
    setDefaultProvider(provider) {
        this.setScopedSetting("global", "defaultProvider", provider);
    }
    setDefaultModel(modelId) {
        this.setScopedSetting("global", "defaultModel", modelId);
    }
    setDefaultModelAndProvider(provider, modelId) {
        this.scopes.global.settings.defaultProvider = provider;
        this.scopes.global.settings.defaultModel = modelId;
        this.markModified("global", "defaultProvider");
        this.markModified("global", "defaultModel");
        this.save("global");
    }
    getSteeringMode() {
        return this.settings.steeringMode || "one-at-a-time";
    }
    setSteeringMode(mode) {
        this.setScopedSetting("global", "steeringMode", mode);
    }
    getFollowUpMode() {
        return this.settings.followUpMode || "one-at-a-time";
    }
    setFollowUpMode(mode) {
        this.setScopedSetting("global", "followUpMode", mode);
    }
    getTheme() {
        return this.settings.theme;
    }
    setTheme(theme) {
        this.setScopedSetting("global", "theme", theme);
    }
    getDefaultThinkingLevel() {
        return this.settings.defaultThinkingLevel;
    }
    setDefaultThinkingLevel(level) {
        this.setScopedSetting("global", "defaultThinkingLevel", level);
    }
    getTransport() {
        return this.settings.transport ?? "auto";
    }
    setTransport(transport) {
        this.setScopedSetting("global", "transport", transport);
    }
    getCompactionEnabled() {
        return this.settings.compaction?.enabled ?? true;
    }
    setCompactionEnabled(enabled) {
        this.setGlobalNestedSetting("compaction", "enabled", enabled);
    }
    getCompactionReserveTokens() {
        return this.settings.compaction?.reserveTokens ?? 16384;
    }
    getCompactionKeepRecentTokens() {
        return this.settings.compaction?.keepRecentTokens ?? 20000;
    }
    getCompactionSettings() {
        return {
            enabled: this.getCompactionEnabled(),
            reserveTokens: this.getCompactionReserveTokens(),
            keepRecentTokens: this.getCompactionKeepRecentTokens(),
        };
    }
    getBranchSummarySettings() {
        return {
            reserveTokens: this.settings.branchSummary?.reserveTokens ?? 16384,
            skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
        };
    }
    getBranchSummarySkipPrompt() {
        return this.settings.branchSummary?.skipPrompt ?? false;
    }
    getRetryEnabled() {
        return this.settings.retry?.enabled ?? true;
    }
    setRetryEnabled(enabled) {
        this.setGlobalNestedSetting("retry", "enabled", enabled);
    }
    getRetrySettings() {
        return {
            enabled: this.getRetryEnabled(),
            maxRetries: this.settings.retry?.maxRetries ?? 3,
            baseDelayMs: this.settings.retry?.baseDelayMs ?? 2000,
        };
    }
    getHttpIdleTimeoutMs() {
        const value = this.settings.httpIdleTimeoutMs;
        const timeoutMs = parseHttpIdleTimeoutMs(value);
        if (timeoutMs !== undefined) {
            return timeoutMs;
        }
        if (value !== undefined) {
            throw new Error(`Invalid httpIdleTimeoutMs setting: ${String(value)}`);
        }
        return DEFAULT_HTTP_IDLE_TIMEOUT_MS;
    }
    setHttpIdleTimeoutMs(timeoutMs) {
        if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
            throw new Error(`Invalid httpIdleTimeoutMs setting: ${String(timeoutMs)}`);
        }
        this.setScopedSetting("global", "httpIdleTimeoutMs", Math.floor(timeoutMs));
    }
    getProviderRetrySettings() {
        return {
            timeoutMs: this.settings.retry?.provider?.timeoutMs,
            maxRetries: this.settings.retry?.provider?.maxRetries,
            maxRetryDelayMs: this.settings.retry?.provider?.maxRetryDelayMs ?? 60000,
        };
    }
    getHideThinkingBlock() {
        return this.settings.hideThinkingBlock ?? false;
    }
    setHideThinkingBlock(hide) {
        this.setScopedSetting("global", "hideThinkingBlock", hide);
    }
    getShellPath() {
        return this.settings.shellPath;
    }
    setShellPath(path) {
        this.setScopedSetting("global", "shellPath", path);
    }
    getQuietStartup() {
        return this.settings.quietStartup ?? false;
    }
    setQuietStartup(quiet) {
        this.setScopedSetting("global", "quietStartup", quiet);
    }
    getShellCommandPrefix() {
        return this.settings.shellCommandPrefix;
    }
    setShellCommandPrefix(prefix) {
        this.setScopedSetting("global", "shellCommandPrefix", prefix);
    }
    getNpmCommand() {
        return this.settings.npmCommand ? [...this.settings.npmCommand] : undefined;
    }
    setNpmCommand(command) {
        this.setScopedSetting("global", "npmCommand", command ? [...command] : undefined);
    }
    getCollapseChangelog() {
        return this.settings.collapseChangelog ?? false;
    }
    setCollapseChangelog(collapse) {
        this.setScopedSetting("global", "collapseChangelog", collapse);
    }
    getEnableInstallTelemetry() {
        return this.settings.enableInstallTelemetry ?? true;
    }
    setEnableInstallTelemetry(enabled) {
        this.setScopedSetting("global", "enableInstallTelemetry", enabled);
    }
    getPackages() {
        return [...(this.settings.packages ?? [])];
    }
    setPackages(packages) {
        this.setScopedSetting("global", "packages", packages);
    }
    setProjectPackages(packages) {
        this.setScopedSetting("project", "packages", packages);
    }
    getExtensionPaths() {
        return [...(this.settings.extensions ?? [])];
    }
    setExtensionPaths(paths) {
        this.setScopedSetting("global", "extensions", paths);
    }
    setProjectExtensionPaths(paths) {
        this.setScopedSetting("project", "extensions", paths);
    }
    getSkillPaths() {
        return [...(this.settings.skills ?? [])];
    }
    setSkillPaths(paths) {
        this.setScopedSetting("global", "skills", paths);
    }
    setProjectSkillPaths(paths) {
        this.setScopedSetting("project", "skills", paths);
    }
    getPromptTemplatePaths() {
        return [...(this.settings.prompts ?? [])];
    }
    setPromptTemplatePaths(paths) {
        this.setScopedSetting("global", "prompts", paths);
    }
    setProjectPromptTemplatePaths(paths) {
        this.setScopedSetting("project", "prompts", paths);
    }
    getThemePaths() {
        return [...(this.settings.themes ?? [])];
    }
    setThemePaths(paths) {
        this.setScopedSetting("global", "themes", paths);
    }
    setProjectThemePaths(paths) {
        this.setScopedSetting("project", "themes", paths);
    }
    getEnableSkillCommands() {
        return this.settings.enableSkillCommands ?? true;
    }
    setEnableSkillCommands(enabled) {
        this.setScopedSetting("global", "enableSkillCommands", enabled);
    }
    getThinkingBudgets() {
        return this.settings.thinkingBudgets;
    }
    getShowImages() {
        return this.settings.terminal?.showImages ?? true;
    }
    setShowImages(show) {
        this.setGlobalNestedSetting("terminal", "showImages", show);
    }
    getImageWidthCells() {
        return resolveIntegerOption(this.settings.terminal?.imageWidthCells, 60, { min: 1 });
    }
    setImageWidthCells(width) {
        this.setGlobalNestedSetting("terminal", "imageWidthCells", Math.max(1, Math.floor(width)));
    }
    getClearOnShrink() {
        return this.settings.terminal?.clearOnShrink ?? false;
    }
    setClearOnShrink(enabled) {
        this.setGlobalNestedSetting("terminal", "clearOnShrink", enabled);
    }
    getShowTerminalProgress() {
        return this.settings.terminal?.showTerminalProgress ?? false;
    }
    setShowTerminalProgress(enabled) {
        this.setGlobalNestedSetting("terminal", "showTerminalProgress", enabled);
    }
    getImageAutoResize() {
        return this.settings.images?.autoResize ?? true;
    }
    setImageAutoResize(enabled) {
        this.setGlobalNestedSetting("images", "autoResize", enabled);
    }
    getBlockImages() {
        return this.settings.images?.blockImages ?? false;
    }
    setBlockImages(blocked) {
        this.setGlobalNestedSetting("images", "blockImages", blocked);
    }
    getEnabledModels() {
        return this.settings.enabledModels;
    }
    setEnabledModels(patterns) {
        this.setScopedSetting("global", "enabledModels", patterns);
    }
    getDoubleEscapeAction() {
        return this.settings.doubleEscapeAction ?? "tree";
    }
    setDoubleEscapeAction(action) {
        this.setScopedSetting("global", "doubleEscapeAction", action);
    }
    getTreeFilterMode() {
        const mode = this.settings.treeFilterMode;
        const valid = ["default", "no-tools", "user-only", "labeled-only", "all"];
        return mode && valid.includes(mode) ? mode : "default";
    }
    setTreeFilterMode(mode) {
        this.setScopedSetting("global", "treeFilterMode", mode);
    }
    getShowHardwareCursor() {
        return this.settings.showHardwareCursor ?? false;
    }
    setShowHardwareCursor(enabled) {
        this.setScopedSetting("global", "showHardwareCursor", enabled);
    }
    getEditorPaddingX() {
        return this.settings.editorPaddingX ?? 0;
    }
    setEditorPaddingX(padding) {
        this.setScopedSetting("global", "editorPaddingX", Math.max(0, Math.min(3, Math.floor(padding))));
    }
    getAutocompleteMaxVisible() {
        return this.settings.autocompleteMaxVisible ?? 5;
    }
    setAutocompleteMaxVisible(maxVisible) {
        this.setScopedSetting("global", "autocompleteMaxVisible", Math.max(3, Math.min(20, Math.floor(maxVisible))));
    }
    getCodeBlockIndent() {
        return this.settings.markdown?.codeBlockIndent ?? "  ";
    }
    getWarnings() {
        return { ...this.settings.warnings };
    }
    setWarnings(warnings) {
        this.setScopedSetting("global", "warnings", { ...warnings });
    }
}
