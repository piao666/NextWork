// Shared runtime probes used by status text and JSON commands.
// Heavy modules stay lazily loaded so fast status output avoids security/provider/gateway costs.
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { getDaemonStatusSummary, getNodeDaemonStatusSummary } from "./status.daemon.js";
const statusUsageModuleLoader = createLazyImportLoader(() => import("./status-usage.runtime.js"));
const securityAuditModuleLoader = createLazyImportLoader(() => import("../security/audit.runtime.js"));
const gatewayCallModuleLoader = createLazyImportLoader(() => import("../gateway/call.js"));
/** Runs the lightweight security audit used by status JSON/all output. */
export async function resolveStatusSecurityAudit(params) {
    const { runSecurityAudit } = await securityAuditModuleLoader.load();
    // The audit owns setup-backed capabilities; inventory projections can name
    // accounts without carrying their channel security adapters.
    return await runSecurityAudit({
        config: params.config,
        sourceConfig: params.sourceConfig,
        deep: false,
        ...(params.timeoutMs !== undefined ? { deepTimeoutMs: params.timeoutMs } : {}),
        includeFilesystem: true,
        includeChannelSecurity: true,
        loadPluginSecurityCollectors: false,
    });
}
/** Loads optional usage and its credential resolver only when requested. */
export async function resolveStatusUsageSummary(params) {
    return (await statusUsageModuleLoader.load()).resolveStatusUsageSummary(params);
}
/** Exposes provider-usage formatting for callers that requested usage. */
export async function loadStatusProviderUsageModule() {
    return (await statusUsageModuleLoader.load()).loadStatusProviderUsageModule();
}
/** Calls gateway health and lets errors propagate to deep status callers. */
export async function resolveStatusGatewayHealth(params) {
    const { callGateway } = await gatewayCallModuleLoader.load();
    return await callGateway({
        method: "health",
        params: { probe: true },
        timeoutMs: params.timeoutMs,
        config: params.config,
    });
}
/** Calls gateway health but converts unreachable/failing probes into an error object. */
export async function resolveStatusGatewayHealthSafe(params) {
    if (!params.gatewayReachable) {
        // Preserve the probe error so status-all can explain why health was not called.
        return { error: params.gatewayProbeError ?? "gateway unreachable" };
    }
    const { callGateway } = await gatewayCallModuleLoader.load();
    return await callGateway({
        method: "health",
        params: { probe: true },
        timeoutMs: params.timeoutMs,
        config: params.config,
        ...params.callOverrides,
    }).catch((err) => ({ error: String(err) }));
}
/** Reads gateway diagnostics while preserving whether data or an unavailable outcome was observed. */
export async function resolveStatusGatewayDiagnosticsSafe(params) {
    if (!params.gatewayReachable) {
        return { ok: false, error: "gateway unreachable" };
    }
    const { callGateway } = await gatewayCallModuleLoader.load();
    return await callGateway({
        method: "diagnostics.stability",
        params: { limit: 1000, ...(params.type ? { type: params.type } : {}) },
        timeoutMs: params.timeoutMs,
        config: params.config,
        ...params.callOverrides,
    }).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error: String(error) }));
}
/** Reads the most recent gateway heartbeat only when the gateway probe succeeded. */
async function resolveStatusLastHeartbeat(params) {
    if (!params.gatewayReachable) {
        return null;
    }
    const { callGateway } = await gatewayCallModuleLoader.load();
    return await callGateway({
        method: "last-heartbeat",
        params: {},
        timeoutMs: params.timeoutMs,
        config: params.config,
    }).catch(() => null);
}
// Default bound for service-manager probes when status runs without an explicit
// --timeout, so a wedged systemd/launchd socket cannot hang `openclaw status`.
const DEFAULT_SERVICE_PROBE_TIMEOUT_MS = 5000;
/** Resolves launchd/systemd summaries for the gateway and node services together. */
export async function resolveStatusServiceSummaries(timeoutMs) {
    const probeTimeoutMs = timeoutMs ?? DEFAULT_SERVICE_PROBE_TIMEOUT_MS;
    return await Promise.all([
        getDaemonStatusSummary(probeTimeoutMs),
        getNodeDaemonStatusSummary(probeTimeoutMs),
    ]);
}
/** Resolves optional usage/deep runtime details plus service summaries for status output. */
async function resolveStatusRuntimeDetails(params) {
    const resolveUsageSummary = params.resolveUsage ?? resolveStatusUsageSummary;
    const resolveGatewayHealthSummary = params.resolveHealth ?? resolveStatusGatewayHealth;
    const usage = params.usage
        ? await resolveUsageSummary({
            timeoutMs: params.timeoutMs,
            config: params.config,
            ...(params.agentId ? { agentId: params.agentId } : {}),
        })
        : undefined;
    // JSON status remains nonthrowing, but requested probe failures must stay visible.
    const health = params.deep
        ? params.suppressHealthErrors
            ? await resolveGatewayHealthSummary({
                config: params.config,
                timeoutMs: params.timeoutMs,
            }).catch((error) => ({ error: String(error) }))
            : await resolveGatewayHealthSummary({
                config: params.config,
                timeoutMs: params.timeoutMs,
            })
        : undefined;
    // Last heartbeat is a deep-only gateway call; fast status should not spend network time here.
    const lastHeartbeat = params.deep
        ? await resolveStatusLastHeartbeat({
            config: params.config,
            timeoutMs: params.timeoutMs,
            gatewayReachable: params.gatewayReachable,
        })
        : null;
    const [gatewayService, nodeService] = await resolveStatusServiceSummaries(params.timeoutMs);
    const result = {
        usage,
        health,
        lastHeartbeat,
        gatewayService,
        nodeService,
    };
    return result;
}
/** Resolves the full runtime snapshot, including optional security audit, for status JSON/text. */
export async function resolveStatusRuntimeSnapshot(params) {
    const securityAudit = params.includeSecurityAudit
        ? await (params.resolveSecurityAudit ?? resolveStatusSecurityAudit)({
            config: params.config,
            sourceConfig: params.sourceConfig,
            timeoutMs: params.timeoutMs,
        })
        : undefined;
    const runtimeDetails = await resolveStatusRuntimeDetails({
        config: params.config,
        timeoutMs: params.timeoutMs,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        usage: params.usage,
        deep: params.deep,
        gatewayReachable: params.gatewayReachable,
        suppressHealthErrors: params.suppressHealthErrors,
        resolveUsage: params.resolveUsage,
        resolveHealth: params.resolveHealth,
    });
    return {
        securityAudit,
        ...runtimeDetails,
    };
}
