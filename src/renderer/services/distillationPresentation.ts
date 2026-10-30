import { type DistillationFile, type DistillationJob, DistillationPhase, DistillationStage, DistillationStatus } from '../../shared/agentDistillation/contracts';

export const DISTILLATION_COPY_INTERVAL_MS = 4000;
export const DISTILLATION_BACKGROUND_DELAY_MS = 45000;
export const DISTILLATION_SUCCESS_DURATION_MS = 3000;

export function hasSkippedDistillationFiles(job?: DistillationJob): boolean {
  return job?.status === DistillationStatus.Succeeded && job.files.some(file => Boolean(file.errorCode));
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
const progressRanges: Record<DistillationStage, readonly [number, number]> = {
  [DistillationStage.Prepare]: [0, 5], [DistillationStage.Plan]: [5, 10],
  [DistillationStage.Parse]: [10, 20], [DistillationStage.Extract]: [20, 70],
  [DistillationStage.Reconcile]: [70, 75], [DistillationStage.Resolve]: [75, 85],
  [DistillationStage.Review]: [85, 90], [DistillationStage.Verify]: [85, 90],
  [DistillationStage.Render]: [90, 95], [DistillationStage.Validate]: [95, 98],
  [DistillationStage.Publish]: [98, 99], [DistillationStage.Complete]: [99, 99],
};

export function distillationProgress(job: Pick<DistillationJob, 'status' | 'stage' | 'completed' | 'total' | 'phase'>): number {
  if (job.status === DistillationStatus.Succeeded) return 100;
  if (job.status === DistillationStatus.Queued) return 0;
  const [start, end] = progressRanges[job.stage] ?? [0, 0];
  const fraction = Number.isFinite(job.completed) && Number.isFinite(job.total) && job.total > 0
    ? Math.min(1, Math.max(0, job.completed / job.total)) : 0;
  const progress = start + (end - start) * fraction;
  if (job.phase === DistillationPhase.Base) return Math.round(progress * 0.4);
  if (job.phase === DistillationPhase.Experience) return Math.round(40 + progress * 0.55);
  if (job.phase === DistillationPhase.Publication) return 99;
  return Math.min(99, Math.round(progress));
}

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
