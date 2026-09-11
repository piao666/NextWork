/** Normalizes manifest-declared CLI command aliases. */
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { isRecord } from "../utils.js";
/** Normalizes manifest command alias records and reports duplicate/invalid entries. */
export function normalizeManifestCommandAliases(value) {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const normalized = [];
    for (const entry of value) {
        if (typeof entry === "string") {
            const name = normalizeOptionalString(entry) ?? "";
            if (name) {
                normalized.push({ name });
            }
            continue;
        }
        if (!isRecord(entry)) {
            continue;
        }
        const name = normalizeOptionalString(entry.name) ?? "";
        if (!name) {
            continue;
        }
        const kind = entry.kind === "runtime-slash" ? entry.kind : undefined;
        const cliCommand = normalizeOptionalString(entry.cliCommand) ?? "";
        normalized.push({
            name,
            ...(kind ? { kind } : {}),
            ...(cliCommand ? { cliCommand } : {}),
        });
    }
    return normalized.length > 0 ? normalized : undefined;
}
export function resolveManifestToolOwnerInRegistry(params) {
    const normalizedToolName = normalizeOptionalLowercaseString(params.toolName);
    if (!normalizedToolName) {
        return undefined;
    }
    for (const plugin of params.registry.plugins) {
        const tools = plugin.contracts?.tools;
        if (!tools || tools.length === 0) {
            continue;
        }
        const match = tools.find((entry) => normalizeOptionalLowercaseString(entry) === normalizedToolName);
        if (match) {
            return { toolName: match, pluginId: plugin.id };
        }
    }
    return undefined;
}
export function resolveManifestCommandAliasOwnerInRegistry(params) {
    const normalizedCommand = normalizeOptionalLowercaseString(params.command);
    if (!normalizedCommand) {
        return undefined;
    }
    const commandIsPluginId = params.registry.plugins.some((plugin) => normalizeOptionalLowercaseString(plugin.id) === normalizedCommand);
    for (const plugin of params.registry.plugins) {
        const alias = plugin.commandAliases?.find((entry) => normalizeOptionalLowercaseString(entry.name) === normalizedCommand);
        if (alias) {
            if (commandIsPluginId && normalizeOptionalLowercaseString(plugin.id) !== normalizedCommand) {
                continue;
            }
            return {
                ...alias,
                pluginId: plugin.id,
                ...(plugin.enabledByDefault === true ? { enabledByDefault: true } : {}),
            };
        }
    }
    return undefined;
}
