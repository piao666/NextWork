import { resolveProviderIdForAuth } from "../../agents/provider-auth-aliases.js";
import { resolveManifestProviderAuthChoices } from "../../plugins/provider-auth-choices.js";
import { supportsSetupManualSecret } from "../../system-agent/setup-inference-auth-options.js";
export function resolveModelProviderCapabilities(params) {
    const env = params.env ?? process.env;
    const resolveProvider = (provider) => resolveProviderIdForAuth(provider, {
        config: params.config,
        env,
        workspaceDir: params.workspaceDir,
        includeUntrustedWorkspacePlugins: false,
        metadataSnapshot: params.metadataSnapshot,
    });
    const capabilities = new Map();
    for (const choice of resolveManifestProviderAuthChoices({
        config: params.config,
        env,
        workspaceDir: params.workspaceDir,
        includeUntrustedWorkspacePlugins: false,
        metadataSnapshot: params.metadataSnapshot,
    })) {
        const provider = resolveProvider(choice.providerId);
        const current = capabilities.get(provider);
        const apiKeySupported = choice.methodId === "api-key";
        const quickApiKeySetup = apiKeySupported && supportsSetupManualSecret(choice);
        capabilities.set(provider, {
            provider,
            apiKeySupported: current?.apiKeySupported === true || apiKeySupported,
            quickApiKeySetup: current?.quickApiKeySetup === true || quickApiKeySetup,
        });
    }
    return {
        capabilities: [...capabilities.values()].toSorted((a, b) => a.provider.localeCompare(b.provider)),
        resolveProvider,
    };
}
