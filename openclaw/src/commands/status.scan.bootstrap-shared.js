// Shared bootstrap for status scans.
// Starts update, Tailscale, agent, and gateway probes with cold-start shortcuts for first-run users.
import { runExec } from "../process/exec.js";
import { createEmptyTaskAuditSummary } from "../tasks/task-registry.audit.shared.js";
import { createEmptyTaskRegistrySummary } from "../tasks/task-registry.summary.js";
import { buildTailscaleHttpsUrl, resolveGatewayProbeSnapshot } from "./status.scan.shared.js";
function buildColdStartUpdateResult() {
    return {
        root: null,
        installKind: "unknown",
        packageManager: "unknown",
    };
}
function buildColdStartAgentLocalStatuses() {
    return {
        defaultId: "main",
        agents: [],
        totalSessions: 0,
        bootstrapPendingCount: 0,
    };
}
/** Builds an empty summary for cold-start status paths that skip network and session work. */
export function buildColdStartStatusSummary() {
    return {
        runtimeVersion: null,
        heartbeat: {
            defaultAgentId: "main",
            agents: [],
        },
        channelSummary: [],
        queuedSystemEvents: [],
        degradedSecretOwners: [],
        tasks: createEmptyTaskRegistrySummary(),
        taskAudit: createEmptyTaskAuditSummary(),
        sessions: {
            paths: [],
            count: 0,
            defaults: { model: null, contextTokens: null },
            recent: [],
            byAgent: [],
        },
    };
}
function shouldSkipStatusScanNetworkChecks(params) {
    // First-run users without channels should get instant status instead of waiting on network probes.
    return params.coldStart && !params.hasConfiguredChannels && params.all !== true;
}
/** Starts the common async probes used by status scans and exposes their promises to callers. */
export async function createStatusScanCoreBootstrap(params) {
    const tailscaleMode = params.cfg.gateway?.tailscale?.mode ?? "off";
    const skipColdStartNetworkChecks = shouldSkipStatusScanNetworkChecks({
        coldStart: params.coldStart,
        hasConfiguredChannels: params.hasConfiguredChannels,
        all: params.opts.all,
    });
    const statusTimeoutMs = params.opts.timeoutMs ?? 10000;
    const updateTimeoutMs = Math.min(params.opts.all ? 6500 : 2500, statusTimeoutMs);
    const tailscaleTimeoutMs = Math.min(1200, statusTimeoutMs);
    const tailscaleDnsPromise = tailscaleMode === "off"
        ? Promise.resolve(null)
        : params
            .getTailnetHostname((cmd, args) => runExec(cmd, args, { timeoutMs: tailscaleTimeoutMs, maxBuffer: 200000 }))
            .catch(() => null);
    const skipNetworkUpdate = skipColdStartNetworkChecks || params.skipUpdateCheck === true;
    // Update checks can hit git/registry, so cold-start status uses a synthetic unknown result.
    const updatePromise = skipNetworkUpdate
        ? Promise.resolve(buildColdStartUpdateResult())
        : params.getUpdateCheckResult({
            timeoutMs: updateTimeoutMs,
            fetchGit: params.fetchGitUpdate ?? true,
            includeRegistry: params.includeRegistryUpdate ?? true,
            updateConfigChannel: params.cfg.update?.channel ?? null,
        });
    const agentStatusPromise = skipColdStartNetworkChecks
        ? Promise.resolve(buildColdStartAgentLocalStatuses())
        : params.getAgentLocalStatuses(params.cfg);
    const gatewayProbePromise = resolveGatewayProbeSnapshot({
        cfg: params.cfg,
        configPath: params.configPath,
        env: params.env,
        opts: {
            ...params.opts,
            ...(params.gatewayProbeTimeoutMs !== undefined
                ? { timeoutMs: params.gatewayProbeTimeoutMs }
                : {}),
            ...(skipColdStartNetworkChecks ? { skipProbe: true } : {}),
            localStatusRpcFallback: params.includeLocalStatusRpcFallback !== false,
        },
    });
    return {
        tailscaleMode,
        tailscaleDnsPromise,
        updatePromise,
        agentStatusPromise,
        gatewayProbePromise,
        skipColdStartNetworkChecks,
        resolveTailscaleHttpsUrl: async () => buildTailscaleHttpsUrl({
            tailscaleMode,
            tailscaleDns: await tailscaleDnsPromise,
            controlUiBasePath: params.cfg.gateway?.controlUi?.basePath,
        }),
    };
}
