import { DistillationLimits, DistillationStage } from '../../shared/agentDistillation/contracts';
import { ExtractionKey } from '../../shared/agentDistillation/v13';

export function modelRequestTimeoutMs(extractionKey?: ExtractionKey, stage?: DistillationStage): number {
  return extractionKey === ExtractionKey.Skills || extractionKey === ExtractionKey.Agents
    || stage === DistillationStage.Reconcile || stage === DistillationStage.Resolve
    || stage === DistillationStage.Verify || stage === DistillationStage.Render
    ? DistillationLimits.StructuredExtractionTimeoutMs : DistillationLimits.ModelTimeoutMs;
}
