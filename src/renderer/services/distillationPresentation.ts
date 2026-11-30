import { type DistillationFile, type DistillationJob, DistillationPhase, DistillationStage, DistillationStatus, isDistillationActive } from '../../shared/agentDistillation/contracts';

export { distillationProgress } from '../../shared/agentDistillation/progress';

export const DISTILLATION_COPY_INTERVAL_MS = 4000;
export const DISTILLATION_BACKGROUND_DELAY_MS = 45000;
export const DISTILLATION_SUCCESS_DURATION_MS = 3000;

export function hasSkippedDistillationFiles(job?: DistillationJob): boolean {
  return job?.status === DistillationStatus.Succeeded && job.files.some(file => Boolean(file.errorCode));
}

export function shouldShowDistillationJob(job: DistillationJob): boolean {
  return isDistillationActive(job.status) || job.status === DistillationStatus.Failed
    || job.status === DistillationStatus.Interrupted || hasSkippedDistillationFiles(job);
}
export const DistillationWaitingCopy = {
  Background: 'background', Responsibilities: 'responsibilities', Workflow: 'workflow',
  Experience: 'experience', Rules: 'rules', Finishing: 'finishing',
} as const;
export type DistillationWaitingCopy = typeof DistillationWaitingCopy[keyof typeof DistillationWaitingCopy];

const waitingCopies = [DistillationWaitingCopy.Responsibilities, DistillationWaitingCopy.Workflow,
  DistillationWaitingCopy.Experience, DistillationWaitingCopy.Rules];
const finishingStages: ReadonlySet<DistillationStage> = new Set([
  DistillationStage.Render, DistillationStage.Validate, DistillationStage.Publish, DistillationStage.Complete,
]);
export function distillationWaitingCopy(elapsedMs: number, stage?: DistillationStage, phase?: DistillationPhase): DistillationWaitingCopy {
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  if (elapsed >= DISTILLATION_BACKGROUND_DELAY_MS) return DistillationWaitingCopy.Background;
  if (phase !== DistillationPhase.Base && elapsed >= waitingCopies.length * DISTILLATION_COPY_INTERVAL_MS && stage && finishingStages.has(stage)) {
    return DistillationWaitingCopy.Finishing;
  }
  return waitingCopies[Math.floor(elapsed / DISTILLATION_COPY_INTERVAL_MS) % waitingCopies.length];
}

export function distillationNeedsAttention(job: DistillationJob): boolean {
  return job.status === DistillationStatus.Succeeded
    && (job.warnings.length > 0 || job.files.some(file => file.errorCode) || Boolean(job.pendingCapabilities?.length));
}

export function distillationJobStatusKey(job: DistillationJob): string {
  if (hasSkippedDistillationFiles(job)) return 'distillation.completedWithSkippedFiles';
  if (job.status === DistillationStatus.Succeeded) {
    return 'distillation.status.succeeded';
  }
  return job.errorCode ? `distillation.error.${job.errorCode}` : `distillation.status.${job.status}`;
}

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
