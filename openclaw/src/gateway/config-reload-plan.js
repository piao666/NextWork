// Gateway config reload planner.
// Maps changed config paths to hot-reload actions, no-ops, or full restarts.
import { listChannelPlugins, } from "../channels/plugins/index.js";
import { getActivePluginHttpRouteRegistry, getActivePluginHttpRouteRegistryVersion, } from "../plugins/runtime.js";
import { DEFAULT_ACCOUNT_ID } from "../routing/account-id.js";
import { isPlainObject } from "../utils.js";
export function isNoopGatewayReloadPlan(plan) {
    return (!plan.restartGateway &&
        plan.hotReasons.length === 0 &&
        !plan.reloadHooks &&
        !plan.refreshHooksPolicy &&
        !plan.restartGmailWatcher &&
        !plan.restartCron &&
        !plan.restartHeartbeat &&
        !plan.reconcileSkillReviewJobs &&
        !plan.restartHealthMonitor &&
        !plan.reloadPlugins &&
        !plan.disposeMcpRuntimes &&
        plan.restartChannels.size === 0 &&
        (plan.restartChannelAccounts?.size ?? 0) === 0);
}
const PLUGIN_INSTALL_TIMESTAMP_KEYS = ["installedAt", "resolvedAt"];
const BASE_RELOAD_RULES = [
    { prefix: "gateway.remote", kind: "none" },
    { prefix: "gateway.reload", kind: "none" },
    // gateway.terminal.* deliberately has no rule here: it falls through to the
    // `gateway` restart rule below. The terminal drives the Control UI CSP (WASM
    // permissions) and the bootstrap availability flag, both fixed at document
    // load, plus live PTYs — none can hot-update a connected client, so a change
    // must restart the gateway (clients reconnect with a fresh page and CSP).
    { prefix: "hooks.gmail", kind: "hot", actions: ["restart-gmail-watcher"] },
    { prefix: "hooks", kind: "hot", actions: ["reload-hooks"] },
    {
        prefix: "agents.defaults.heartbeat",
        kind: "hot",
        actions: ["restart-heartbeat"],
    },
    {
        prefix: "agents.defaults.sessionStore",
        kind: "hot",
        actions: ["refresh-hooks-policy"],
    },
    { prefix: "agents.defaults", kind: "hot" },
    {
        prefix: "agents.defaults.models",
        kind: "hot",
        actions: ["restart-heartbeat"],
    },
    {
        prefix: "agents.defaults.modelPolicy",
        kind: "hot",
        actions: ["restart-heartbeat"],
    },
    {
        prefix: "agents.defaults.model",
        kind: "hot",
        actions: ["restart-heartbeat"],
    },
    {
        prefix: "models",
        kind: "hot",
        actions: ["restart-heartbeat"],
    },
    {
        prefix: "agents.entries",
        kind: "hot",
        actions: ["restart-heartbeat", "refresh-hooks-policy"],
    },
    { prefix: "agents.ownership", kind: "hot", actions: ["refresh-hooks-policy"] },
    { prefix: "agent.heartbeat", kind: "hot", actions: ["restart-heartbeat"] },
    {
        prefix: "skills.workshop.autonomous.mode",
        kind: "hot",
        actions: ["reconcile-skill-review-jobs"],
    },
    { prefix: "cron", kind: "hot", actions: ["restart-cron"] },
    // The dedicated Apps listener and origin are created once during Gateway
    // startup; disposing MCP runtimes cannot move or create that HTTP server.
    { prefix: "mcp.apps", kind: "restart" },
    { prefix: "mcp", kind: "hot", actions: ["dispose-mcp-runtimes"] },
    // The proxy listener, per-start CA, and run-token registry are Gateway-owned.
    { prefix: "secrets.egressProxy", kind: "restart" },
    { prefix: "plugins.load", kind: "restart" },
    { prefix: "plugins.installs", kind: "restart" },
    // Capability ownership changes must replace the plugin generation that owns its routes.
    { prefix: "talk.provider", kind: "hot", actions: ["reload-plugins"] },
    { prefix: "talk.realtime.provider", kind: "hot", actions: ["reload-plugins"] },
];
const BASE_RELOAD_RULES_TAIL = [
    { prefix: "meta", kind: "none" },
    { prefix: "identity", kind: "none" },
    { prefix: "wizard", kind: "none" },
    { prefix: "logging", kind: "none" },
    { prefix: "agents", kind: "none" },
    { prefix: "tools", kind: "hot" },
    { prefix: "bindings", kind: "none" },
    { prefix: "audio", kind: "none" },
    { prefix: "agent", kind: "none" },
    { prefix: "routing", kind: "none" },
    { prefix: "messages", kind: "none" },
    { prefix: "session", kind: "none" },
    { prefix: "talk", kind: "none" },
    { prefix: "skills", kind: "none" },
    { prefix: "secrets", kind: "none" },
    { prefix: "session.scope", kind: "hot", actions: ["refresh-hooks-policy"] },
    { prefix: "session.store", kind: "hot", actions: ["refresh-hooks-policy"] },
    { prefix: "plugins", kind: "hot", actions: ["reload-plugins", "dispose-mcp-runtimes"] },
    { prefix: "tui", kind: "none" },
    { prefix: "ui", kind: "none" },
    { prefix: "gateway", kind: "restart" },
    { prefix: "discovery", kind: "restart" },
];
let cachedReloadRules = null;
let cachedRegistry = null;
let cachedGatewayRegistryVersion = -1;
function listReloadRules() {
    // Reload metadata is gateway policy owned by the process-root registry.
    const registry = getActivePluginHttpRouteRegistry();
    const gatewayRegistryVersion = getActivePluginHttpRouteRegistryVersion();
    // Plugin/channel reload rules are process-stable until the root registry
    // version changes; cache them to keep every config diff cheap.
    if (registry !== cachedRegistry || gatewayRegistryVersion !== cachedGatewayRegistryVersion) {
        cachedReloadRules = null;
        cachedRegistry = registry;
        cachedGatewayRegistryVersion = gatewayRegistryVersion;
    }
    if (cachedReloadRules) {
        return cachedReloadRules;
    }
    // Channel docking: plugins contribute hot reload/no-op prefixes here.
    const channelPlugins = listChannelPlugins();
    const channelReloadRules = channelPlugins.flatMap((plugin) => {
        const restartAction = plugin.reload?.accountScopedRestart
            ? `restart-channel-account:${plugin.id}`
            : `restart-channel:${plugin.id}`;
        return (plugin.reload?.configPrefixes ?? [])
            .map((prefix) => {
            const rule = {
                prefix,
                kind: "hot",
                actions: [restartAction],
            };
            if (plugin.reload?.accountScopedRestart) {
                rule.accountScopedPlugin = plugin;
            }
            return rule;
        })
            .concat((plugin.reload?.noopPrefixes ?? []).map((prefix) => ({
            prefix,
            kind: "none",
        })));
    });
    const channelPluginStateRules = channelPlugins.flatMap((plugin) => [
        {
            prefix: `plugins.entries.${plugin.id}`,
            kind: "hot",
            actions: [
                "reload-plugins",
                "dispose-mcp-runtimes",
                `restart-channel:${plugin.id}`,
            ],
        },
    ]);
    const pluginReloadRules = (registry?.reloads ?? []).flatMap((entry) => (entry.registration.restartPrefixes ?? [])
        .map((prefix) => ({
        prefix,
        kind: "restart",
    }))
        .concat((entry.registration.hotPrefixes ?? []).map((prefix) => ({
        prefix,
        kind: "hot",
    })), (entry.registration.noopPrefixes ?? []).map((prefix) => ({
        prefix,
        kind: "none",
    }))));
    const rules = [
        ...BASE_RELOAD_RULES,
        ...pluginReloadRules,
        ...channelReloadRules,
        ...channelPluginStateRules,
        // Channel snapshots capture the shared fallback. Fan out by default while
        // preserving explicit plugin/channel policies above on equal-prefix ties.
        {
            prefix: "agents.defaults.mediaMaxMb",
            kind: "hot",
            actions: channelPlugins.map(({ id }) => `restart-channel:${id}`),
        },
        ...BASE_RELOAD_RULES_TAIL,
    ];
    // Narrow config contracts must override broad owner fallbacks. Sort once per
    // registry snapshot so the hot path can retain first-match semantics.
    rules.sort((a, b) => b.prefix.length - a.prefix.length);
    cachedReloadRules = rules;
    return rules;
}
function matchRule(path) {
    for (const rule of listReloadRules()) {
        if (path === rule.prefix || path.startsWith(`${rule.prefix}.`)) {
            return rule;
        }
    }
    return null;
}
export function resolveConfigReloadMetadata(path) {
    if (isPluginInstallTimestampPath(path)) {
        return { kind: "none" };
    }
    return { kind: matchRule(path)?.kind ?? "restart" };
}
function isPluginInstallTimestampPath(path) {
    // Legacy compatibility only: new plugin install metadata lives in the
    // managed plugin index, but old config writes may still touch this path.
    return /^plugins\.installs\..+\.(installedAt|resolvedAt)$/.test(path);
}
function getPluginInstallRecords(config) {
    if (!isPlainObject(config)) {
        return {};
    }
    const plugins = config.plugins;
    if (!isPlainObject(plugins)) {
        return {};
    }
    // Keep legacy config install records out of gateway restart decisions while
    // migration/doctor moves them into the managed plugin index install records.
    const installs = plugins.installs;
    return isPlainObject(installs) ? installs : {};
}
function listPluginInstallRecordDiffPaths(prevConfig, nextConfig, visit) {
    const prevInstalls = getPluginInstallRecords(prevConfig);
    const nextInstalls = getPluginInstallRecords(nextConfig);
    const ids = new Set([...Object.keys(prevInstalls), ...Object.keys(nextInstalls)]);
    const paths = [];
    for (const id of ids) {
        visit({ id, prevRecord: prevInstalls[id], nextRecord: nextInstalls[id], paths });
    }
    return paths;
}
export function listPluginInstallTimestampMetadataPaths(prevConfig, nextConfig) {
    return listPluginInstallRecordDiffPaths(prevConfig, nextConfig, ({ id, prevRecord, nextRecord, paths }) => {
        if (!isPlainObject(prevRecord) || !isPlainObject(nextRecord)) {
            return;
        }
        for (const key of PLUGIN_INSTALL_TIMESTAMP_KEYS) {
            if (prevRecord[key] !== nextRecord[key]) {
                paths.push(`plugins.installs.${id}.${key}`);
            }
        }
    });
}
export function listPluginInstallWholeRecordPaths(prevConfig, nextConfig) {
    return listPluginInstallRecordDiffPaths(prevConfig, nextConfig, ({ id, prevRecord, nextRecord, paths }) => {
        if (!isPlainObject(prevRecord) || !isPlainObject(nextRecord)) {
            paths.push(`plugins.installs.${id}`);
        }
    });
}
function extractAccountIdFromPath(channel, path) {
    const prefix = `channels.${channel}.accounts.`;
    if (!path.startsWith(prefix)) {
        return null;
    }
    const rest = path.slice(prefix.length);
    if (rest.length === 0) {
        return null;
    }
    const dotIdx = rest.indexOf(".");
    const id = dotIdx === -1 ? rest : rest.slice(0, dotIdx);
    if (id.length === 0) {
        return null;
    }
    // Default config is the inheritance base, so it can change every account.
    if (id === DEFAULT_ACCOUNT_ID) {
        return null;
    }
    return id;
}
function isResolvableChannelAccount(params) {
    if (!params.plugin) {
        return false;
    }
    try {
        if (!params.plugin.config.listAccountIds(params.config).includes(params.accountId)) {
            return false;
        }
        params.plugin.config.resolveAccount(params.config, params.accountId);
        return true;
    }
    catch {
        return false;
    }
}
export function buildGatewayReloadPlan(changedPaths, options = {}) {
    const noopPaths = new Set(options.noopPaths);
    const forceChangedPaths = new Set(options.forceChangedPaths);
    const restartChannelAccounts = new Map();
    const plan = {
        changedPaths,
        restartGateway: false,
        restartReasons: [],
        hotReasons: [],
        reloadHooks: false,
        restartGmailWatcher: false,
        restartCron: false,
        restartHeartbeat: false,
        reconcileSkillReviewJobs: false,
        restartHealthMonitor: false,
        reloadPlugins: false,
        restartChannels: new Set(),
        disposeMcpRuntimes: false,
        restartChannelAccounts,
        noopPaths: [],
    };
    const applyAction = (action, originatingPath, accountScopedPlugin) => {
        if (action.startsWith("restart-channel-account:")) {
            const channel = action.slice("restart-channel-account:".length);
            const accountId = extractAccountIdFromPath(channel, originatingPath);
            if (accountId !== null) {
                if (options.candidateConfig &&
                    !isResolvableChannelAccount({
                        plugin: accountScopedPlugin,
                        accountId,
                        config: options.candidateConfig,
                    })) {
                    plan.restartChannels.add(channel);
                    return;
                }
                let set = restartChannelAccounts.get(channel);
                if (!set) {
                    set = new Set();
                    restartChannelAccounts.set(channel, set);
                }
                set.add(accountId);
                return;
            }
            plan.restartChannels.add(channel);
            return;
        }
        if (action.startsWith("restart-channel:")) {
            const channel = action.slice("restart-channel:".length);
            plan.restartChannels.add(channel);
            return;
        }
        switch (action) {
            case "reload-hooks":
                plan.reloadHooks = true;
                break;
            case "refresh-hooks-policy":
                plan.refreshHooksPolicy = true;
                break;
            case "restart-gmail-watcher":
                plan.restartGmailWatcher = true;
                break;
            case "restart-cron":
                plan.restartCron = true;
                break;
            case "restart-heartbeat":
                plan.restartHeartbeat = true;
                break;
            case "reconcile-skill-review-jobs":
                plan.reconcileSkillReviewJobs = true;
                break;
            case "restart-health-monitor":
                plan.restartHealthMonitor = true;
                break;
            case "reload-plugins":
                plan.reloadPlugins = true;
                break;
            case "dispose-mcp-runtimes":
                plan.disposeMcpRuntimes = true;
                break;
            default:
                break;
        }
    };
    for (const path of changedPaths) {
        const isTimestampNoop = !forceChangedPaths.has(path) &&
            (noopPaths.size > 0 ? noopPaths.has(path) : isPluginInstallTimestampPath(path));
        if (isTimestampNoop) {
            plan.noopPaths.push(path);
            continue;
        }
        const rule = matchRule(path);
        if (!rule) {
            plan.restartGateway = true;
            plan.restartReasons.push(path);
            continue;
        }
        if (rule.kind === "restart") {
            plan.restartGateway = true;
            plan.restartReasons.push(path);
            continue;
        }
        if (rule.kind === "none") {
            plan.noopPaths.push(path);
            continue;
        }
        plan.hotReasons.push(path);
        for (const action of rule.actions ?? []) {
            applyAction(action, path, rule.accountScopedPlugin);
        }
    }
    // A wholesale restart covers its account targets and must run only once.
    for (const channel of plan.restartChannels) {
        restartChannelAccounts.delete(channel);
    }
    if (plan.restartGmailWatcher) {
        plan.reloadHooks = true;
    }
    return plan;
}
