// Shared doctor dispatcher for channel plugin repair, warning, and compatibility adapters.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { getBundledChannelPlugin, getBundledChannelSetupPlugin, } from "../../../channels/plugins/bundled.js";
import { resolveReadOnlyChannelPluginsForConfig } from "../../../channels/plugins/read-only.js";
import { getLoadedChannelPlugin } from "../../../channels/plugins/registry.js";
import { isUnresolvedSecretInputError } from "../../../config/types.secrets.js";
import { listDoctorConfiguredChannelIds } from "./configured-channel-ids.js";
const channelDoctorFunctionKeys = new Set([
    "normalizeCompatibilityConfig",
    "collectPreviewWarnings",
    "collectMutableAllowlistWarnings",
    "repairConfig",
    "runConfigSequence",
    "cleanStaleConfig",
    "collectEmptyAllowlistExtraWarnings",
    "shouldSkipDefaultEmptyGroupAllowlistWarning",
]);
const channelDoctorBooleanKeys = new Set([
    "groupAllowFromFallbackToAllowFrom",
    "warnOnEmptyGroupSenderAllowlist",
]);
const channelDoctorEnumValues = {
    dmAllowFromMode: new Set(["topOnly", "topOrNested", "nestedOnly"]),
    groupModel: new Set(["sender", "route", "hybrid"]),
};
function collectConfiguredChannelIds(cfg) {
    return listDoctorConfiguredChannelIds(cfg, {
        configEntryPolicy: "enabled",
        skipWhenPluginsDisabled: true,
        excludeExplicitlyDisabled: true,
        sort: "codepoint",
    }).filter((channelId) => !isChannelDoctorBlockedByConfig(channelId, cfg));
}
function isChannelDoctorBlockedByConfig(channelId, cfg) {
    if (cfg.plugins?.enabled === false) {
        return true;
    }
    const normalizedChannelId = normalizeOptionalLowercaseString(channelId) ?? channelId;
    if (cfg.plugins?.entries?.[normalizedChannelId]?.enabled === false) {
        return true;
    }
    const channelEntry = cfg.channels?.[normalizedChannelId];
    return (Boolean(channelEntry && typeof channelEntry === "object" && !Array.isArray(channelEntry)) &&
        channelEntry.enabled === false);
}
function safeGetLoadedChannelPlugin(id) {
    try {
        return getLoadedChannelPlugin(id);
    }
    catch {
        return undefined;
    }
}
function safeGetBundledChannelSetupPlugin(id) {
    try {
        return getBundledChannelSetupPlugin(id);
    }
    catch {
        return undefined;
    }
}
function safeGetBundledChannelPlugin(id) {
    try {
        return getBundledChannelPlugin(id);
    }
    catch {
        return undefined;
    }
}
function safeListReadOnlyChannelPlugins(context) {
    try {
        return resolveReadOnlyChannelPluginsForConfig(context.cfg, {
            ...(context.env ? { env: context.env } : {}),
            includePersistedAuthState: false,
            includeSetupFallbackPlugins: true,
        }).plugins;
    }
    catch {
        return [];
    }
}
function listReadOnlyChannelPluginsById(context) {
    return new Map(safeListReadOnlyChannelPlugins(context).map((plugin) => [plugin.id, plugin]));
}
function mergeDoctorAdapters(adapters) {
    const merged = {};
    for (const adapter of adapters) {
        if (!adapter) {
            continue;
        }
        for (const [key, value] of Object.entries(adapter)) {
            // Earlier adapters win so read-only installed plugins can override bundled fallbacks.
            if (merged[key] !== undefined) {
                continue;
            }
            if (!isValidChannelDoctorAdapterValue(key, value)) {
                continue;
            }
            merged[key] = value;
        }
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
}
function isValidChannelDoctorAdapterValue(key, value) {
    if (value == null) {
        return false;
    }
    if (channelDoctorFunctionKeys.has(key)) {
        return typeof value === "function";
    }
    if (channelDoctorBooleanKeys.has(key)) {
        return typeof value === "boolean";
    }
    const enumValues = channelDoctorEnumValues[key];
    if (enumValues) {
        return typeof value === "string" && enumValues.has(value);
    }
    if (key === "legacyConfigRules") {
        return Array.isArray(value);
    }
    return false;
}
function listChannelDoctorEntries(channelIds, context, options = {}) {
    if (channelIds.length === 0) {
        return [];
    }
    const selectedIds = new Set(channelIds.filter((id) => !isChannelDoctorBlockedByConfig(id, context.cfg)));
    if (selectedIds.size === 0) {
        return [];
    }
    const readOnlyPluginsById = options.readOnlyPluginsById ?? listReadOnlyChannelPluginsById(context);
    const entries = [];
    for (const id of selectedIds) {
        const doctor = mergeDoctorAdapters([
            readOnlyPluginsById.get(id)?.doctor,
            safeGetLoadedChannelPlugin(id)?.doctor,
            safeGetBundledChannelSetupPlugin(id)?.doctor,
            safeGetBundledChannelPlugin(id)?.doctor,
        ]);
        if (!doctor) {
            continue;
        }
        entries.push({ id, doctor });
    }
    return entries;
}
function toPluginEmptyAllowlistContext({ cfg: _cfg, ...params }) {
    return params;
}
function collectEmptyAllowlistExtraWarningsForEntries(entries, params) {
    const warnings = [];
    const pluginParams = toPluginEmptyAllowlistContext(params);
    for (const entry of entries) {
        const lines = entry.doctor.collectEmptyAllowlistExtraWarnings?.(pluginParams);
        if (lines?.length) {
            warnings.push(...lines);
        }
    }
    return warnings;
}
function shouldSkipDefaultEmptyGroupAllowlistWarningForEntries(entries, params) {
    const pluginParams = toPluginEmptyAllowlistContext(params);
    return entries.some((entry) => entry.doctor.shouldSkipDefaultEmptyGroupAllowlistWarning?.(pluginParams) === true);
}
function appendChannelDoctorMutation(mutations, currentCfg, mutation) {
    if (mutation?.changes.length) {
        mutations.push(mutation);
        return mutation.config;
    }
    if (mutation?.warnings?.length) {
        mutations.push({ config: currentCfg, changes: [], warnings: mutation.warnings });
    }
    return currentCfg;
}
/** Build cached empty-allowlist hooks backed by channel doctor adapters. */
export function createChannelDoctorEmptyAllowlistPolicyHooks(context) {
    const readOnlyPluginsById = listReadOnlyChannelPluginsById(context);
    const entriesByChannel = new Map();
    const entriesForChannel = (channelName) => {
        const existing = entriesByChannel.get(channelName);
        if (existing) {
            return existing;
        }
        const entries = listChannelDoctorEntries([channelName], context, { readOnlyPluginsById });
        entriesByChannel.set(channelName, entries);
        return entries;
    };
    return {
        extraWarningsForAccount: (params) => collectEmptyAllowlistExtraWarningsForEntries(entriesForChannel(params.channelName), params),
        shouldSkipDefaultEmptyGroupAllowlistWarning: (params) => shouldSkipDefaultEmptyGroupAllowlistWarningForEntries(entriesForChannel(params.channelName), params),
    };
}
/** Run interactive/non-interactive channel setup repair sequences and collect notes. */
export async function runChannelDoctorConfigSequences(params) {
    const changeNotes = [];
    const warningNotes = [];
    for (const entry of listChannelDoctorEntries(collectConfiguredChannelIds(params.cfg), {
        cfg: params.cfg,
        env: params.env,
    })) {
        const result = await entry.doctor.runConfigSequence?.(params);
        if (!result) {
            continue;
        }
        changeNotes.push(...result.changeNotes);
        warningNotes.push(...result.warningNotes);
    }
    return { changeNotes, warningNotes };
}
/** Collect compatibility migrations from configured channel doctor adapters in order. */
export function collectChannelDoctorCompatibilityMutations(cfg, options = {}) {
    const channelIds = collectConfiguredChannelIds(cfg);
    const mutations = [];
    let nextCfg = cfg;
    for (const entry of listChannelDoctorEntries(channelIds, { cfg, env: options.env })) {
        const mutation = entry.doctor.normalizeCompatibilityConfig?.({ cfg: nextCfg });
        nextCfg = appendChannelDoctorMutation(mutations, nextCfg, mutation);
    }
    return mutations;
}
/** Collect stale channel config cleanup mutations from configured channel doctor adapters. */
export async function collectChannelDoctorStaleConfigMutations(cfg, options = {}) {
    const mutations = [];
    let nextCfg = cfg;
    const channelIds = options.channelIds ?? collectConfiguredChannelIds(cfg);
    for (const entry of listChannelDoctorEntries(channelIds, {
        cfg,
        env: options.env,
    })) {
        const mutation = await entry.doctor.cleanStaleConfig?.({ cfg: nextCfg });
        nextCfg = appendChannelDoctorMutation(mutations, nextCfg, mutation);
    }
    return mutations;
}
/** Collect channel-specific doctor preview warnings for configured channels. */
export async function collectChannelDoctorPreviewWarnings(params) {
    const warnings = [];
    for (const entry of listChannelDoctorEntries(collectConfiguredChannelIds(params.cfg), {
        cfg: params.cfg,
        env: params.env,
    })) {
        let lines;
        try {
            lines = await entry.doctor.collectPreviewWarnings?.(params);
        }
        catch (error) {
            if (!isUnresolvedSecretInputError(error)) {
                throw error;
            }
            warnings.push(`- channels.${entry.id}: configured SecretRef at ${error.path} is unavailable in doctor preview; skipping secret-backed channel preview checks.`);
            continue;
        }
        if (lines?.length) {
            warnings.push(...lines);
        }
    }
    return warnings;
}
/** Collect warnings for mutable channel allowlists that doctor cannot safely edit. */
export async function collectChannelDoctorMutableAllowlistWarnings(params) {
    const warnings = [];
    for (const entry of listChannelDoctorEntries(collectConfiguredChannelIds(params.cfg), {
        cfg: params.cfg,
        env: params.env,
    })) {
        const lines = await entry.doctor.collectMutableAllowlistWarnings?.(params);
        if (lines?.length) {
            warnings.push(...lines);
        }
    }
    return warnings;
}
/** Collect channel repair mutations and warning-only repair results from doctor adapters. */
export async function collectChannelDoctorRepairMutations(params) {
    const mutations = [];
    let nextCfg = params.cfg;
    for (const entry of listChannelDoctorEntries(collectConfiguredChannelIds(params.cfg), {
        cfg: params.cfg,
        env: params.env,
    })) {
        const mutation = await entry.doctor.repairConfig?.({
            cfg: nextCfg,
            doctorFixCommand: params.doctorFixCommand,
            ...(params.env ? { env: params.env } : {}),
        });
        nextCfg = appendChannelDoctorMutation(mutations, nextCfg, mutation);
    }
    return mutations;
}
/** Collect plugin-provided empty allowlist warning lines for one channel/account context. */
export function collectChannelDoctorEmptyAllowlistExtraWarnings(params) {
    return collectEmptyAllowlistExtraWarningsForEntries(listChannelDoctorEntries([params.channelName], {
        cfg: params.cfg ?? {},
    }), params);
}
/** Return true when a channel doctor owns empty group-allowlist warning behavior. */
export function shouldSkipChannelDoctorDefaultEmptyGroupAllowlistWarning(params) {
    return shouldSkipDefaultEmptyGroupAllowlistWarningForEntries(listChannelDoctorEntries([params.channelName], {
        cfg: params.cfg ?? {},
    }), params);
}
