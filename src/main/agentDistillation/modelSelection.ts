import { ProviderName, ProviderRegistry } from '../../shared/providers';
import { type ApiConfigResolution, listProviderSourceEntries, resolveRawApiConfig } from '../libs/claudeSettings';

export function resolveDistillationModel(modelRef?: string): ApiConfigResolution {
  if (!modelRef) return resolveRawApiConfig();
  const separator = modelRef.indexOf('/');
  if (separator <= 0 || separator === modelRef.length - 1) return { config: null, error: 'Invalid selected model reference.' };
  const providerId = modelRef.slice(0, separator);
  const modelId = modelRef.slice(separator + 1);
  const providerName = providerId === ProviderName.LobsteraiServer ? ProviderName.LobsteraiServer
    : listProviderSourceEntries().find(provider => provider.providerName === providerId
      || ProviderRegistry.getOpenClawProviderIdForConfig(provider.providerName, provider) === providerId)?.providerName;
  if (!providerName) return { config: null, error: 'Selected model provider is unavailable.' };
  return resolveRawApiConfig({ modelId, providerName });
}
