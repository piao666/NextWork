import { expectDefined } from "@openclaw/normalization-core";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { formatUnknownChannelMessage } from "../../cli/error-format.js";
import { resolveMissingOfficialExternalChannelPluginRepairHint, resolveMissingOfficialExternalChannelPluginRepairHints, } from "../../plugins/official-external-plugin-repair-hints.js";
import { defaultRuntime } from "../../runtime.js";
import { isAccountEnabled } from "../../shared/account-enabled.js";
import { asBoolean } from "../../utils/boolean.js";
import { isDeliverableMessageChannel, normalizeMessageChannel, } from "../../utils/message-channel.js";
import { createDedupeCache } from "../dedupe.js";
import { formatErrorMessage } from "../errors.js";
import { normalizeDeliverableOutboundChannel, resolveOutboundChannelPlugin, } from "./channel-resolution.js";
import { listRuntimeVisibleChannelPlugins } from "./runtime-visible-channels.js";
function resolveAvailableKnownChannel(params) {
    const normalized = normalizeDeliverableOutboundChannel(params.value);
    if (!normalized) {
        return undefined;
    }
    // Pass `allowBootstrap: true` so the in-agent message tool path can resolve
    // outbound channels in processes where external channel adapters have not
    // been eagerly loaded (e.g. `openclaw agent --local`). Already-loaded and
    // bundled plugins still resolve through side-effect-free fast paths first.
    // Without the bootstrap fallback, official external channels can surface as
    // the recurring "Channel is unavailable" error on `--local`-routed
    // dispatches that the CLI send-path could deliver to.
    // Adjacent to #77254 (cron-announce / final-reply paths); this closes the
    // remaining in-agent caller in the same family.
    const plugin = resolveOutboundChannelPlugin({
        channel: normalized,
        cfg: params.cfg,
        agentId: params.agentId,
        allowBootstrap: true,
    });
    return plugin ? { channel: normalized, plugin } : undefined;
}
/** Checks whether a channel has a non-disabled config entry. */
export function isConfiguredChannel(cfg, channelId) {
    const channels = cfg.channels;
    if (!channels || typeof channels !== "object" || Array.isArray(channels)) {
        return false;
    }
    const entry = channels[channelId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return false;
    }
    return entry.enabled !== false;
}
function listConfiguredOfficialExternalRepairHints(cfg) {
    const channels = cfg.channels;
    if (!channels || typeof channels !== "object" || Array.isArray(channels)) {
        return [];
    }
    return resolveMissingOfficialExternalChannelPluginRepairHints({
        config: cfg,
        channelIds: Object.keys(channels).filter((channelId) => isConfiguredChannel(cfg, channelId)),
    });
}
function formatMissingOfficialExternalChannelsMessage(hints) {
    if (hints.length === 1) {
        const hint = hints[0];
        if (!hint) {
            return "";
        }
        return `Configured official external channel ${hint.label} is missing its plugin. ${hint.repairHint}`;
    }
    const labels = hints.map((hint) => hint.label).join(", ");
    const installCommands = hints.map((hint) => hint.installCommand).join("; ");
    return `Configured official external channels ${labels} are missing their plugins. Run: openclaw doctor --fix, or install individually: ${installCommands}.`;
}
function formatNoConfiguredChannelsMessage() {
    return [
        "Channel is required (no configured channels detected).",
        "Run openclaw channels add to configure one, or pass --channel <channel> after enabling a channel.",
        "Use openclaw channels list --all to see available channel ids.",
    ].join(" ");
}
function formatMultipleConfiguredChannelsMessage(configured) {
    return [
        `Channel is required when multiple channels are configured: ${configured.join(", ")}.`,
        "Pass --channel <channel> to choose one.",
    ].join(" ");
}
const CHANNEL_SELECTION_ERROR_DEDUPE_LIMIT = 1024;
// Bound process-lifetime warning state; evicted plugin/account failures may log again.
const loggedChannelSelectionErrors = createDedupeCache({
    ttlMs: 0,
    maxSize: CHANNEL_SELECTION_ERROR_DEDUPE_LIMIT,
});
function logChannelSelectionError(params) {
    const message = formatErrorMessage(params.error);
    const key = `${params.pluginId}:${params.accountId}:${params.operation}:${message}`;
    if (loggedChannelSelectionErrors.check(key)) {
        return;
    }
    defaultRuntime.error?.(`[channel-selection] ${params.pluginId}(${params.accountId}) ${params.operation} failed: ${message}`);
}
async function isPluginConfigured(plugin, cfg, accountResolution) {
    const accountIds = plugin.config.listAccountIds(cfg);
    for (const accountId of accountIds) {
        let operation = "inspectAccount";
        let inspection;
        let account;
        try {
            inspection = asOptionalRecord(accountResolution === "read_only"
                ? await plugin.config.inspectAccount?.(cfg, accountId)
                : undefined);
            operation = "resolveAccount";
            account = inspection ?? plugin.config.resolveAccount(cfg, accountId);
        }
        catch (error) {
            logChannelSelectionError({
                pluginId: plugin.id,
                accountId,
                operation,
                error,
            });
            continue;
        }
        const enabled = asBoolean(inspection?.enabled) ??
            (plugin.config.isEnabled ? plugin.config.isEnabled(account, cfg) : isAccountEnabled(account));
        if (!enabled) {
            continue;
        }
        try {
            const configured = asBoolean(inspection?.configured) ??
                (await plugin.config.isConfigured?.(account, cfg)) ??
                true;
            if (configured) {
                return true;
            }
        }
        catch (error) {
            logChannelSelectionError({
                pluginId: plugin.id,
                accountId,
                operation: "isConfigured",
                error,
            });
        }
    }
    return false;
}
async function listConfiguredMessageChannelPlugins(cfg, accountResolution = "strict") {
    const plugins = [];
    for (const plugin of listRuntimeVisibleChannelPlugins()) {
        if (!isDeliverableMessageChannel(plugin.id)) {
            continue;
        }
        if (await isPluginConfigured(plugin, cfg, accountResolution)) {
            plugins.push(plugin);
        }
    }
    return plugins;
}
/** Lists deliverable channels with at least one enabled, configured account. */
export async function listConfiguredMessageChannels(cfg) {
    return (await listConfiguredMessageChannelPlugins(cfg)).map((plugin) => plugin.id);
}
/** Resolves the message action channel from explicit input, context fallback, or config. */
export async function resolveMessageChannelSelection(params) {
    const normalized = normalizeMessageChannel(params.channel);
    if (normalized) {
        const availableExplicit = resolveAvailableKnownChannel({
            cfg: params.cfg,
            value: params.channel,
            agentId: params.agentId,
        });
        if (!availableExplicit) {
            const fallback = resolveAvailableKnownChannel({
                cfg: params.cfg,
                value: params.fallbackChannel,
                agentId: params.agentId,
            });
            if (fallback) {
                return {
                    channel: fallback.channel,
                    plugin: fallback.plugin,
                    configured: [],
                    source: "tool-context-fallback",
                };
            }
            if (!isDeliverableMessageChannel(normalized)) {
                throw new Error(formatUnknownChannelMessage({ channel: normalized }));
            }
            const repairHint = isConfiguredChannel(params.cfg, normalized)
                ? resolveMissingOfficialExternalChannelPluginRepairHint({
                    config: params.cfg,
                    channelId: normalized,
                })
                : null;
            if (repairHint?.channelId === normalized) {
                throw new Error(`Channel is unavailable: ${normalized}. ${repairHint.repairHint}`);
            }
            throw new Error(`Channel is unavailable: ${normalized}`);
        }
        return {
            channel: availableExplicit.channel,
            plugin: availableExplicit.plugin,
            configured: [],
            source: "explicit",
        };
    }
    const fallback = resolveAvailableKnownChannel({
        cfg: params.cfg,
        value: params.fallbackChannel,
        agentId: params.agentId,
    });
    if (fallback) {
        return {
            channel: fallback.channel,
            plugin: fallback.plugin,
            configured: [],
            source: "tool-context-fallback",
        };
    }
    const configuredPlugins = await listConfiguredMessageChannelPlugins(params.cfg, params.accountResolution);
    const configured = configuredPlugins.map((plugin) => plugin.id);
    if (configuredPlugins.length === 1) {
        const plugin = expectDefined(configuredPlugins[0], "configured plugin at 0");
        return {
            channel: plugin.id,
            plugin,
            configured,
            source: "single-configured",
        };
    }
    if (configured.length === 0) {
        const repairHints = listConfiguredOfficialExternalRepairHints(params.cfg);
        if (repairHints.length > 0) {
            throw new Error(`Channel is required (no available channels detected). ${formatMissingOfficialExternalChannelsMessage(repairHints)}`);
        }
        throw new Error(formatNoConfiguredChannelsMessage());
    }
    throw new Error(formatMultipleConfiguredChannelsMessage(configured));
}
