// Stores plugin command registry state for the current process lifecycle.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { normalizeAgentPromptSurfaceKind } from "./agent-prompt-surface-kind.js";
import { listRegisteredPluginCommands } from "./plugin-command-registry.js";
import { requireActivePluginRegistry } from "./runtime.js";
const getPluginCommandMap = () => new Map(listRegisteredPluginCommands(resolveCompatibilityPluginCommandRegistry()).map((command) => [
    `/${normalizeOptionalLowercaseString(command.name) ?? ""}`,
    command,
]));
export const resolveCompatibilityPluginCommandRegistry = requireActivePluginRegistry;
export const pluginCommands = new Proxy(new Map(), {
    get(_target, property) {
        if (property === "clear") {
            return () => {
                resolveCompatibilityPluginCommandRegistry().commands.length = 0;
            };
        }
        const map = getPluginCommandMap();
        const value = Reflect.get(map, property, map);
        return typeof value === "function" ? value.bind(map) : value;
    },
});
export function clearPluginCommands() {
    pluginCommands.clear();
}
export function isTrustedReservedCommandOwner(command) {
    return command.ownership === "reserved";
}
export function canExposeSenderIsOwner(command) {
    return ((Array.isArray(command.requiredScopes) && command.requiredScopes.length > 0) ||
        command.trustedOwnerStatusExposure === true);
}
export function listRegisteredPluginAgentPromptGuidance(params) {
    const lines = [];
    const seen = new Set();
    // Plugin discovery can complete in a different order on the next run; only
    // canonical command ownership may decide bytes in the cached prompt prefix.
    const commands = Array.from(pluginCommands.values()).toSorted((left, right) => {
        if (left.pluginId !== right.pluginId) {
            return left.pluginId < right.pluginId ? -1 : 1;
        }
        return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
    for (const command of commands) {
        for (const entry of command.agentPromptGuidance ?? []) {
            const trimmed = resolveAgentPromptGuidanceTextForSurface(entry, {
                surface: params?.surface ? normalizeAgentPromptSurfaceKind(params.surface) : undefined,
                includeLegacyGlobalGuidance: params?.includeLegacyGlobalGuidance ?? true,
            });
            if (!trimmed || seen.has(trimmed)) {
                continue;
            }
            seen.add(trimmed);
            lines.push(trimmed);
        }
    }
    return lines;
}
function resolveAgentPromptGuidanceTextForSurface(entry, params) {
    if (typeof entry === "string") {
        return params.includeLegacyGlobalGuidance ? entry.trim() : undefined;
    }
    const text = entry.text.trim();
    if (!params.surface) {
        return text;
    }
    if (!entry.surfaces || entry.surfaces.length === 0) {
        return params.includeLegacyGlobalGuidance ? text : undefined;
    }
    return entry.surfaces.includes(params.surface) ? text : undefined;
}
