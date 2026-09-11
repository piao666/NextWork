// Shared status scan overview used by compact status, status --json, and status --all.
// It collects config, update, gateway, channel, and local agent state before specialized callers add details.
import { resolveGatewayAuthTokenSourceConflict } from "../gateway/auth-token-source-conflict.js";
import { resolveOsSummary } from "../infra/os-summary.js";
import { applyLoggingConfig } from "../logging/logger.js";
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { buildColdStartStatusSummary, createStatusScanCoreBootstrap, } from "./status.scan.bootstrap-shared.js";
const statusScanDepsRuntimeModuleLoader = createLazyImportLoader(() => import("./status.scan.deps.runtime.js"));
const statusAgentLocalModuleLoader = createLazyImportLoader(() => import("./status.agent-local.js"));
const statusUpdateModuleLoader = createLazyImportLoader(() => import("./status.update.js"));
const statusScanRuntimeModuleLoader = createLazyImportLoader(() => import("./status.scan.runtime.js"));
const gatewayCallModuleLoader = createLazyImportLoader(() => import("../gateway/call.js"));
const statusSummaryModuleLoader = createLazyImportLoader(() => import("../status/summary.js"));
const channelPluginIdsModuleLoader = createLazyImportLoader(() => import("../plugins/channel-plugin-ids.js"));
const configModuleLoader = createLazyImportLoader(() => import("../config/config.js"));
const controlUiLinksModuleLoader = createLazyImportLoader(() => import("../gateway/control-ui-links.js"));
const commandConfigResolutionModuleLoader = createLazyImportLoader(() => import("../cli/command-config-resolution.js"));
const commandSecretTargetsModuleLoader = createLazyImportLoader(() => import("../cli/command-secret-targets.js"));
async function resolveStatusChannelsStatus(params) {
    if (!params.gatewayReachable) {
        // Avoid a second gateway call after probe failure; channel tables can still summarize local config.
        return null;
    }
    const { callGateway } = await gatewayCallModuleLoader.load();
    return await callGateway({
        config: params.cfg,
        configPath: params.configPath,
        method: "channels.status",
        params: {
            probe: false,
            timeoutMs: Math.min(8000, params.opts.timeoutMs ?? 10000),
        },
        timeoutMs: Math.min(params.opts.all ? 5000 : 2500, params.opts.timeoutMs ?? 10000),
        ...(params.useGatewayCallOverrides === true ? (params.gatewayCallOverrides ?? {}) : {}),
    }).catch(() => null);
}
/** Collects the common status scan data shared by text, JSON, and status-all commands. */
export async function collectStatusScanOverview(params) {
    const env = params.env ?? process.env;
    if (params.labels?.loadingConfig) {
        params.progress?.setLabel(params.labels.loadingConfig);
    }
    const { snapshot } = await (await import("../cli/command-config-snapshot.js")).readCommandConfigSnapshot({ observe: false, skipPluginValidation: true });
    const testRuntime = env.VITEST === "true" || env.VITEST_POOL_ID !== undefined || env.NODE_ENV === "test";
    const coldStart = !snapshot.exists && !(params.allowMissingConfigFastPath && testRuntime);
    const skipMissingConfig = coldStart && params.allowMissingConfigFastPath === true;
    const sourceConfig = skipMissingConfig ? {} : snapshot.sourceConfig;
    const loadedConfig = skipMissingConfig ? {} : snapshot.runtimeConfig;
    const configDiagnostics = skipMissingConfig || snapshot.valid ? null : { path: snapshot.path, issues: snapshot.issues };
    const { resolvedConfig: cfg, diagnostics } = skipMissingConfig
        ? { resolvedConfig: loadedConfig, diagnostics: [] }
        : await commandConfigResolutionModuleLoader
            .load()
            .then(async ({ resolveCommandConfigWithSecrets }) => resolveCommandConfigWithSecrets({
            config: loadedConfig,
            commandName: params.commandName,
            targetIds: (await commandSecretTargetsModuleLoader.load()).getStatusCommandSecretTargetIds(loadedConfig, env, {
                includeChannelTargets: params.includeChannelSecretTargets,
            }),
            mode: "read_only_status",
            ...(params.runtime ? { runtime: params.runtime } : {}),
        }));
    const tokenConflict = resolveGatewayAuthTokenSourceConflict({ cfg: sourceConfig, env });
    const secretDiagnostics = tokenConflict
        ? [...diagnostics, tokenConflict.diagnostic]
        : diagnostics;
    applyLoggingConfig(cfg.logging);
    params.progress?.tick();
    const hasConfiguredChannels = params.resolveHasConfiguredChannels
        ? await params.resolveHasConfiguredChannels(cfg, sourceConfig)
        : await channelPluginIdsModuleLoader.load().then(({ hasConfiguredChannelsForReadOnlyScope }) => hasConfiguredChannelsForReadOnlyScope({
            config: cfg,
            activationSourceConfig: sourceConfig,
        }));
    const osSummary = resolveOsSummary();
    const gatewayProbeTimeoutMs = typeof params.gatewayProbeTimeoutMs === "function"
        ? params.gatewayProbeTimeoutMs(cfg)
        : params.gatewayProbeTimeoutMs;
    const bootstrap = await createStatusScanCoreBootstrap({
        coldStart,
        cfg,
        configPath: snapshot.path,
        env,
        hasConfiguredChannels,
        opts: params.opts,
        skipUpdateCheck: params.skipUpdateCheck,
        fetchGitUpdate: params.fetchGitUpdate,
        includeRegistryUpdate: params.includeRegistryUpdate,
        includeLocalStatusRpcFallback: params.includeLocalStatusRpcFallback,
        gatewayProbeTimeoutMs,
        getTailnetHostname: async (runner) => {
            return await statusScanDepsRuntimeModuleLoader
                .load()
                .then(({ getTailnetHostname }) => getTailnetHostname(runner));
        },
        getUpdateCheckResult: async (updateParams) => await statusUpdateModuleLoader
            .load()
            .then(({ getUpdateCheckResult }) => getUpdateCheckResult(updateParams)),
        getAgentLocalStatuses: async (bootstrapCfg) => await statusAgentLocalModuleLoader
            .load()
            .then(({ getAgentLocalStatuses }) => getAgentLocalStatuses(bootstrapCfg)),
    });
    if (params.labels?.checkingTailscale) {
        params.progress?.setLabel(params.labels.checkingTailscale);
    }
    const tailscaleDns = await bootstrap.tailscaleDnsPromise;
    params.progress?.tick();
    if (params.labels?.checkingForUpdates) {
        params.progress?.setLabel(params.labels.checkingForUpdates);
    }
    const update = await bootstrap.updatePromise;
    params.progress?.tick();
    if (params.labels?.resolvingAgents) {
        params.progress?.setLabel(params.labels.resolvingAgents);
    }
    const agentStatus = await bootstrap.agentStatusPromise;
    params.progress?.tick();
    if (params.labels?.probingGateway) {
        params.progress?.setLabel(params.labels.probingGateway);
    }
    const gatewaySnapshot = await bootstrap.gatewayProbePromise;
    params.progress?.tick();
    let runtimeDegradation = null;
    if (gatewaySnapshot.gatewayReachable) {
        const status = await gatewayCallModuleLoader.load().then(({ callGateway }) => callGateway({
            config: cfg,
            configPath: snapshot.path,
            method: "status",
            params: { includeChannelSummary: false },
            timeoutMs: Math.min(5000, params.opts.timeoutMs ?? 10000),
            ...gatewaySnapshot.gatewayCallOverrides,
        }).catch(() => null));
        runtimeDegradation = status && {
            degradedSecretOwners: status.degradedSecretOwners ?? [],
            degradedPlugins: status.degradedPlugins ?? [],
        };
    }
    const tailscaleHttpsUrl = await bootstrap.resolveTailscaleHttpsUrl();
    const advertisedControlUiLinks = params.includeAdvertisedControlUiLinks === true && cfg.gateway?.controlUi?.enabled !== false
        ? await controlUiLinksModuleLoader.load().then(async ({ resolveAdvertisedControlUiLinks }) => resolveAdvertisedControlUiLinks({
            port: (await configModuleLoader.load()).resolveGatewayPort(cfg),
            bind: cfg.gateway?.bind,
            customBindHost: cfg.gateway?.customBindHost,
            basePath: cfg.gateway?.controlUi?.basePath,
            tlsEnabled: cfg.gateway?.tls?.enabled === true,
        }))
        : undefined;
    const includeChannelsData = params.includeChannelsData !== false;
    const includeLiveChannelStatus = params.includeLiveChannelStatus !== false;
    const { channelsStatus, channelIssues, channels } = includeChannelsData
        ? await (async () => {
            if (params.labels?.queryingChannelStatus) {
                params.progress?.setLabel(params.labels.queryingChannelStatus);
            }
            const channelsStatusLocal = includeLiveChannelStatus
                ? await resolveStatusChannelsStatus({
                    cfg,
                    configPath: snapshot.path,
                    gatewayReachable: gatewaySnapshot.gatewayReachable,
                    opts: params.opts,
                    gatewayCallOverrides: gatewaySnapshot.gatewayCallOverrides,
                    useGatewayCallOverrides: params.useGatewayCallOverridesForChannelsStatus,
                })
                : null;
            params.progress?.tick();
            // Runtime channel helpers stay lazy because JSON fast paths can skip channel data entirely.
            const { collectChannelStatusIssues, buildChannelsTable } = await statusScanRuntimeModuleLoader
                .load()
                .then(({ statusScanRuntime }) => statusScanRuntime);
            const channelIssuesLocal = channelsStatusLocal
                ? collectChannelStatusIssues(channelsStatusLocal)
                : [];
            if (params.labels?.summarizingChannels) {
                params.progress?.setLabel(params.labels.summarizingChannels);
            }
            const channelsLocal = await buildChannelsTable(cfg, {
                showSecrets: params.showSecrets,
                sourceConfig,
                includeSetupFallbackPlugins: params.includeChannelSetupRuntimeFallback !== false,
                liveChannelStatus: channelsStatusLocal,
                ...(params.channelCredentialResolutionSkipped === true
                    ? { credentialResolutionSkipped: true }
                    : {}),
            });
            params.progress?.tick();
            return {
                channelsStatus: channelsStatusLocal,
                channelIssues: channelIssuesLocal,
                channels: channelsLocal,
            };
        })()
        : {
            // Some JSON/fast scans only need gateway/config fields; keep channel output structurally empty.
            channelsStatus: null,
            channelIssues: [],
            channels: { rows: [], details: [] },
        };
    return {
        env,
        coldStart,
        hasConfiguredChannels,
        skipColdStartNetworkChecks: bootstrap.skipColdStartNetworkChecks,
        cfg,
        sourceConfig,
        configDiagnostics,
        secretDiagnostics,
        osSummary,
        tailscaleMode: bootstrap.tailscaleMode,
        tailscaleDns,
        tailscaleHttpsUrl,
        ...(advertisedControlUiLinks ? { advertisedControlUiLinks } : {}),
        update,
        gatewaySnapshot,
        runtimeDegradation,
        channelsStatus,
        channelIssues,
        channels,
        agentStatus,
    };
}
/** Resolves the summary object from overview data, preserving cold-start fast-path behavior. */
export async function resolveStatusSummaryFromOverview(params) {
    if (params.overview.skipColdStartNetworkChecks) {
        return buildColdStartStatusSummary();
    }
    const summary = await statusSummaryModuleLoader.load().then(({ getStatusSummary }) => getStatusSummary({
        config: params.overview.cfg,
        sourceConfig: params.overview.sourceConfig,
        // CLI scans own channel output separately; skip duplicate plugin discovery in the summary.
        includeChannelSummary: false,
    }));
    return params.overview.runtimeDegradation
        ? { ...summary, ...params.overview.runtimeDegradation }
        : summary;
}
