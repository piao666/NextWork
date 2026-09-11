/**
 * Provider authentication recovery hint builder.
 *
 * Prefers plugin manifest login commands, then falls back to configure/env-var guidance.
 */
import { formatCliCommand } from "../cli/command-format.js";
import { resolveManifestProviderAuthChoices } from "../plugins/provider-auth-choices.js";
import { normalizeProviderId } from "./model-selection.js";
import { resolveProviderAuthAliasMap } from "./provider-auth-aliases.js";
// Builds short auth recovery hints for provider errors. Manifest auth choices
// can supply a provider-specific login command before generic configure/env help.
function normalizeProviderIdForAuth(providerId, aliases) {
    const normalized = normalizeProviderId(providerId);
    return normalized ? (aliases[normalized] ?? normalized) : normalized;
}
function matchesProviderAuthChoice(choice, providerId, aliases) {
    const normalized = normalizeProviderIdForAuth(providerId, aliases);
    if (!normalized) {
        return false;
    }
    return normalizeProviderIdForAuth(choice.providerId, aliases) === normalized;
}
function resolveProviderAuthLoginCommand(params) {
    const aliases = resolveProviderAuthAliasMap(params);
    const choice = resolveManifestProviderAuthChoices(params).find((candidate) => matchesProviderAuthChoice(candidate, params.provider, aliases));
    if (!choice) {
        return undefined;
    }
    const providerId = normalizeProviderIdForAuth(choice.providerId, aliases);
    return formatCliCommand(`openclaw models auth login --provider ${providerId}`);
}
/** Build a concise user-facing hint for recovering provider authentication. */
export function buildProviderAuthRecoveryHint(params) {
    const loginCommand = resolveProviderAuthLoginCommand(params);
    const parts = [];
    if (loginCommand) {
        parts.push(`Run \`${loginCommand}\``);
    }
    if (params.includeConfigure !== false) {
        parts.push(`\`${formatCliCommand("openclaw configure")}\``);
    }
    if (params.includeEnvVar) {
        parts.push("set an API key env var");
    }
    if (parts.length === 0) {
        return `Run \`${formatCliCommand("openclaw configure")}\`.`;
    }
    if (parts.length === 1) {
        return `${parts[0]}.`;
    }
    if (parts.length === 2) {
        return `${parts[0]} or ${parts[1]}.`;
    }
    return `${parts[0]}, ${parts[1]}, or ${parts[2]}.`;
}
