import { DistillationLimits, DistillationStage } from '../../shared/agentDistillation/contracts';
import { ExtractionKey } from '../../shared/agentDistillation/v13';
import { ApiFormat, ProviderName } from '../../shared/providers';

export function modelRequestThinking(providerName: string | undefined, modelId: string, apiType: string | undefined): Record<string, unknown> {
  if (providerName !== ProviderName.LobsteraiServer || apiType !== ApiFormat.OpenAI || !/^deepseek-v4(?:\.\d+)*(?:-|$)/i.test(modelId)) return {};
  return { thinking: { type: 'disabled' } };
}

export function modelRequestTimeoutMs(extractionKey?: ExtractionKey, stage?: DistillationStage): number {
  return extractionKey === ExtractionKey.Skills || extractionKey === ExtractionKey.Agents
    || stage === DistillationStage.Reconcile || stage === DistillationStage.Resolve
    || stage === DistillationStage.Verify || stage === DistillationStage.Render
    ? DistillationLimits.StructuredExtractionTimeoutMs : DistillationLimits.ModelTimeoutMs;
}
