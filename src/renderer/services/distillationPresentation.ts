import { type DistillationFile, DistillationStatus } from '../../shared/agentDistillation/contracts';

export function distillationFileSummary(file: DistillationFile, status: DistillationStatus, translate: (key: string) => string): string {
  if (file.excluded) return translate('distillation.referenceExcluded');
  if (file.errorCode) return translate(`distillation.error.${file.errorCode}`);
  if (file.unitCount === undefined) {
    if (file.extractionComplete) return translate('distillation.extractedPendingValidation');
    return translate(file.blockCount === undefined ? 'distillation.stage.parse' : 'distillation.parsed');
  }
  if (!file.unitCount) return translate('distillation.noUnits');
  const extracted = `${file.unitCount} ${translate('distillation.units')}`;
  if (file.acceptedCount === undefined) return extracted;
  const key = status === DistillationStatus.Succeeded ? 'distillation.applied' : 'distillation.prepared';
  return `${extracted} / ${file.acceptedCount} ${translate(key)}`;
}
