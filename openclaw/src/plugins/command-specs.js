// Normalizes plugin command specs for CLI and slash command surfaces.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { getLoadedChannelPlugin } from "../channels/plugins/index.js";
import { resolveReadOnlyChannelCommandDefaults } from "../channels/plugins/read-only-command-defaults.js";
import { pluginCommands } from "./command-registry-state.js";
import { pluginCommandSupportsChannel, projectPluginCommandNativeMetadata, } from "./plugin-command-metadata.js";
function resolvePluginTextName(command) {
    const name = command.name.trim();
    return name || command.name;
}
function pluginNativeCommandsEnabled(providerName, options) {
    if (!providerName) {
        return true;
    }
    const commandDefaults = options.config
        ? resolveReadOnlyChannelCommandDefaults(providerName, {
            ...options,
            config: options.config,
        })
        : undefined;
    return ((getLoadedChannelPlugin(providerName)?.commands ?? commandDefaults)
        ?.nativeCommandsAutoEnabled === true);
}
export function getPluginCommandSpecs(provider, options = {}) {
    const providerName = normalizeOptionalLowercaseString(provider);
    if (!pluginNativeCommandsEnabled(providerName, options)) {
        return [];
    }
    return listProviderPluginCommandSpecs(providerName);
}
export function getPluginCommandEntrySpecs(provider, options = {}) {
    const providerName = normalizeOptionalLowercaseString(provider);
    const nativeCommandsEnabled = pluginNativeCommandsEnabled(providerName, options);
    return Array.from(pluginCommands.values())
        .map((cmd) => serializePluginCommandEntrySpec(cmd, providerName, nativeCommandsEnabled))
        .filter((spec) => spec !== null);
}
export function getPluginCommandEntrySpecsFromRegistrations(commands, provider, options = {}) {
    const providerName = normalizeOptionalLowercaseString(provider);
    const nativeCommandsEnabled = pluginNativeCommandsEnabled(providerName, options);
    return commands
        .map((entry) => serializePluginCommandEntrySpec(entry.command, providerName, nativeCommandsEnabled))
        .filter((spec) => spec !== null);
}
/** Resolve plugin command specs for a provider's native naming surface without support gating. */
export function listProviderPluginCommandSpecs(provider) {
    return Array.from(pluginCommands.values())
        .filter((cmd) => pluginCommandSupportsChannel(cmd, provider))
        .map((cmd) => serializePluginCommandSpec(cmd, provider));
}
function serializePluginCommandSpec(cmd, provider) {
    const metadata = projectPluginCommandNativeMetadata(cmd, provider);
    const spec = {
        name: metadata.name,
        description: metadata.description,
        acceptsArgs: metadata.acceptsArgs,
    };
    if (metadata.descriptionLocalizations) {
        spec.descriptionLocalizations = { ...metadata.descriptionLocalizations };
    }
    return spec;
}
function serializePluginCommandEntrySpec(cmd, provider, nativeCommandsEnabled) {
    if (!pluginCommandSupportsChannel(cmd, provider)) {
        return null;
    }
    const nativeName = nativeCommandsEnabled
        ? projectPluginCommandNativeMetadata(cmd, provider).name
        : undefined;
    return {
        name: resolvePluginTextName(cmd),
        description: cmd.description.trim(),
        acceptsArgs: cmd.acceptsArgs ?? false,
        ...(nativeName ? { nativeName } : {}),
        ...(cmd.clientPresentation ? { clientPresentation: cmd.clientPresentation } : {}),
    };
}
