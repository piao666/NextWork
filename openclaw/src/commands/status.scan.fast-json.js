// Fast `openclaw status --json` scan policy.
// Skips channel tables and most network/update work unless `--all` asks for fuller evidence.
import { GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA } from "../config/bundled-channel-config-metadata.generated.js";
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { isRecord } from "../utils.js";
import { executeStatusScanFromOverview } from "./status.scan-execute.ts";
import { collectStatusScanOverview } from "./status.scan-overview.ts";
const statusScanMemoryModuleLoader = createLazyImportLoader(() => import("./status.scan-memory.js"));
const statusScanPluginStatusModuleLoader = createLazyImportLoader(() => import("../plugins/status.js"));
const IGNORED_CHANNEL_CONFIG_KEYS = new Set(["defaults", "modelByChannel"]);
const STATUS_JSON_CHANNEL_ENV_PREFIXES = GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA.filter((entry) => entry.configurable !== false).map((entry) => `${entry.channelId.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}_`);
const STATUS_JSON_CHANNEL_ENV_VARS = new Set(GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA.filter((entry) => entry.configurable !== false).flatMap((entry) => entry.channelEnvVars ?? []));
function hasMeaningfulStatusJsonChannelConfig(value) {
    if (!isRecord(value)) {
        return false;
    }
    return Object.keys(value).some((key) => key !== "enabled");
}
function hasExplicitStatusJsonChannelConfig(cfg) {
    if (!isRecord(cfg.channels)) {
        return false;
    }
    for (const [key, value] of Object.entries(cfg.channels)) {
        if (IGNORED_CHANNEL_CONFIG_KEYS.has(key)) {
            continue;
        }
        // `enabled` alone can be a default scaffold; require another configured field.
        if (hasMeaningfulStatusJsonChannelConfig(value)) {
            return true;
        }
    }
    return false;
}
function hasStatusJsonChannelEnvConfig(env = process.env) {
    for (const [key, value] of Object.entries(env)) {
        if (typeof value !== "string" || value.trim().length === 0) {
            continue;
        }
        if (STATUS_JSON_CHANNEL_ENV_VARS.has(key) ||
            STATUS_JSON_CHANNEL_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
            return true;
        }
    }
    return false;
}
function hasPotentialConfiguredChannelsForStatusJson(cfg) {
    return hasExplicitStatusJsonChannelConfig(cfg) || hasStatusJsonChannelEnvConfig();
}
/** Runs status JSON with an injectable policy for tests and specialized callers. */
export async function scanStatusJsonWithPolicy(opts, runtime, policy) {
    const overview = await collectStatusScanOverview({
        env: process.env,
        commandName: policy.commandName,
        opts,
        showSecrets: false,
        runtime,
        allowMissingConfigFastPath: policy.allowMissingConfigFastPath,
        resolveHasConfiguredChannels: policy.resolveHasConfiguredChannels,
        includeChannelsData: false,
        // Fast JSON only needs to know whether channels may exist; it does not render channel tables.
        includeChannelSecretTargets: false,
        fetchGitUpdate: policy.fetchGitUpdate,
        includeRegistryUpdate: policy.includeRegistryUpdate,
        includeLocalStatusRpcFallback: policy.includeLocalStatusRpcFallback,
        gatewayProbeTimeoutMs: policy.gatewayProbeTimeoutMs,
    });
    const pluginCompatibility = opts.all
        ? await statusScanPluginStatusModuleLoader
            .load()
            .then(({ buildPluginCompatibilitySnapshotNotices }) => buildPluginCompatibilitySnapshotNotices({ config: overview.cfg }))
        : [];
    return await executeStatusScanFromOverview({
        overview,
        runtime,
        resolveMemory: policy.resolveMemory,
        channelIssues: [],
        channels: { rows: [], details: [] },
        pluginCompatibility,
    });
}
/** Runs the default fast status JSON scan. */
export async function scanStatusJsonFast(opts, runtime) {
    return await scanStatusJsonWithPolicy(opts, runtime, {
        commandName: "status --json",
        allowMissingConfigFastPath: true,
        fetchGitUpdate: opts.all === true,
        includeRegistryUpdate: opts.all === true,
        includeLocalStatusRpcFallback: opts.all === true,
        gatewayProbeTimeoutMs: opts.all === true ? undefined : () => opts.timeoutMs ?? 1000,
        resolveHasConfiguredChannels: (cfg) => hasPotentialConfiguredChannelsForStatusJson(cfg),
        resolveMemory: async ({ cfg, agentStatus, memoryPlugin }) => {
            if (!opts.all) {
                return null;
            }
            const { resolveDefaultMemoryDatabasePath, resolveStatusMemoryStatusSnapshot } = await statusScanMemoryModuleLoader.load();
            return await resolveStatusMemoryStatusSnapshot({
                cfg,
                agentStatus,
                memoryPlugin,
                requireDefaultDatabasePath: resolveDefaultMemoryDatabasePath,
            });
        },
    });
}
