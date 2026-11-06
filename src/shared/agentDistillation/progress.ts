import { type DistillationJob, DistillationPhase, DistillationStage, DistillationStatus } from './contracts';

const ranges: Record<DistillationStage, readonly [number, number]> = {
  [DistillationStage.Prepare]: [0, 5], [DistillationStage.Plan]: [5, 10],
  [DistillationStage.Parse]: [10, 20], [DistillationStage.Extract]: [20, 70],
  [DistillationStage.Reconcile]: [70, 75], [DistillationStage.Resolve]: [75, 85],
  [DistillationStage.Review]: [85, 90], [DistillationStage.Verify]: [85, 90],
  [DistillationStage.Render]: [90, 95], [DistillationStage.Validate]: [95, 98],
  [DistillationStage.Publish]: [98, 99], [DistillationStage.Complete]: [99, 99],
};
const fraction = (completed = 0, total = 0) => Number.isFinite(completed) && Number.isFinite(total) && total > 0
  ? Math.min(1, Math.max(0, completed / total)) : 0;
type ProgressJob = Pick<DistillationJob, 'status' | 'stage' | 'completed' | 'total' | 'phase' | 'longMaterial' | 'progressPercent'>;

export function distillationProgress(job: ProgressJob): number {
  if (job.status === DistillationStatus.Succeeded) return 100;
  const previous = Number.isFinite(job.progressPercent) ? job.progressPercent! : 0;
  if (job.status === DistillationStatus.Queued) return Math.min(99, Math.max(0, previous));
  const [start, end] = ranges[job.stage] ?? [0, 0];
  let progress = start + (end - start) * fraction(job.completed, job.total);
  if (job.phase === DistillationPhase.Base) progress *= 0.4;
  if (job.phase === DistillationPhase.Experience) {
    progress = 40 + progress * 0.55;
    if (job.longMaterial?.totalBatches && start < 90) {
      progress = 51 + 38 * fraction(job.longMaterial.completedBatches, job.longMaterial.totalBatches);
    }
  }
  if (job.phase === DistillationPhase.Publication) progress = 99;
  return Math.min(99, Math.max(0, previous, Math.round(progress)));
}
