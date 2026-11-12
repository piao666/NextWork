import { DistillationLimits, DistillationStage } from '../../shared/agentDistillation/contracts';
import { ExtractionKey } from '../../shared/agentDistillation/v13';
import { ApiFormat, ProviderName } from '../../shared/providers';

export function modelRequestThinking(providerName: string | undefined, modelId: string, apiType: string | undefined): Record<string, unknown> {
  if (providerName !== ProviderName.LobsteraiServer || apiType !== ApiFormat.OpenAI) return {};
  if (/^deepseek-v4(?:\.\d+)*(?:-|$)/i.test(modelId)) return { thinking: { type: 'disabled' } };
  if (/^glm-5\.3$/i.test(modelId)) return { thinking: { type: 'enabled' }, reasoning_effort: 'low' };
  if (/^kimi-k3$/i.test(modelId)) return { reasoning_effort: 'minimal' };
  return {};
}

export function modelRequestMaximumOutputTokens(providerName: string | undefined, modelId: string, apiType: string | undefined, configuredMaximum?: number): number {
  const knownReasoningModel = providerName === ProviderName.LobsteraiServer && apiType === ApiFormat.OpenAI && /^glm-5\.3$/i.test(modelId);
  const fallback = knownReasoningModel ? DistillationLimits.ResolvedOutputTokens : DistillationLimits.ModelOutputTokens;
  const maximum = configuredMaximum !== undefined && Number.isFinite(configuredMaximum) && configuredMaximum >= 1
    ? Math.floor(configuredMaximum) : fallback;
  return maximum;
}

export function modelRequestTimeoutMs(extractionKey?: ExtractionKey, stage?: DistillationStage): number {
  return extractionKey === ExtractionKey.Skills || extractionKey === ExtractionKey.Agents
    || stage === DistillationStage.Reconcile || stage === DistillationStage.Resolve
    || stage === DistillationStage.Verify || stage === DistillationStage.Render
    ? DistillationLimits.StructuredExtractionTimeoutMs : DistillationLimits.ModelTimeoutMs;
}
