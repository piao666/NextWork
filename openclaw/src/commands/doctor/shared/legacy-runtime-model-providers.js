// Legacy model-provider aliases that encoded runtime/backend selection in model refs.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeStaticProviderModelId } from "../../../agents/model-ref-shared.js";
const LEGACY_RUNTIME_MODEL_PROVIDER_ALIASES = [
    {
        legacyProvider: "codex",
        provider: "openai",
        runtime: "codex",
        cli: false,
        requiresRuntimePolicy: true,
    },
    {
        legacyProvider: "codex-cli",
        provider: "openai",
        runtime: "codex",
        cli: false,
        requiresRuntimePolicy: true,
    },
    {
        legacyProvider: "claude-cli",
        provider: "anthropic",
        runtime: "claude-cli",
        cli: true,
        requiresRuntimePolicy: true,
    },
    {
        legacyProvider: "google-gemini-cli",
        provider: "google",
        runtime: "google-gemini-cli",
        cli: true,
        requiresRuntimePolicy: true,
    },
];
function normalizeLegacyRuntimeProviderId(provider) {
    const normalized = provider.trim().toLowerCase();
    return normalized === "anthropic-cli" ? "claude-cli" : normalizeProviderId(normalized);
}
const LEGACY_ALIAS_BY_PROVIDER = new Map(LEGACY_RUNTIME_MODEL_PROVIDER_ALIASES.map((entry) => [
    normalizeLegacyRuntimeProviderId(entry.legacyProvider),
    entry,
]));
/** List legacy model-provider aliases that doctor can migrate to provider/runtime policy. */
export function listLegacyRuntimeModelProviderAliases() {
    return LEGACY_RUNTIME_MODEL_PROVIDER_ALIASES;
}
/** Return true when a legacy provider alias requires writing explicit runtime policy. */
export function legacyRuntimeModelAliasRequiresRuntimePolicy(provider) {
    return (LEGACY_ALIAS_BY_PROVIDER.get(normalizeLegacyRuntimeProviderId(provider))
        ?.requiresRuntimePolicy === true);
}
function resolveLegacyRuntimeModelProviderAlias(provider) {
    return LEGACY_ALIAS_BY_PROVIDER.get(normalizeLegacyRuntimeProviderId(provider));
}
/** Rewrite a legacy runtime-encoded model ref to canonical provider/model plus runtime intent. */
export function migrateLegacyRuntimeModelRef(raw) {
    const trimmed = raw.trim();
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || slash >= trimmed.length - 1) {
        return null;
    }
    const alias = resolveLegacyRuntimeModelProviderAlias(trimmed.slice(0, slash));
    if (!alias) {
        return null;
    }
    const rawModel = trimmed.slice(slash + 1).trim();
    const model = normalizeStaticProviderModelId(alias.provider, rawModel);
    if (!model) {
        return null;
    }
    return {
        ref: `${alias.provider}/${model}`,
        legacyProvider: alias.legacyProvider,
        provider: alias.provider,
        model,
        runtime: alias.runtime,
        cli: alias.cli,
    };
}
