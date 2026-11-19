import { type DistillationJob, DistillationStatus, isDistillationActive } from '../../shared/agentDistillation/contracts';

interface JobsSnapshot {
  jobs: DistillationJob[];
  error: string;
}

interface JobsFeedDependencies {
  load: () => Promise<DistillationJob[]>;
  onSucceeded: () => void;
  errorMessage: (error: unknown) => string;
}

export const EMPTY_DISTILLATION_JOBS: JobsSnapshot = { jobs: [], error: '' };
const ACTIVE_POLL_MS = 1500;
const IDLE_POLL_MS = 10_000;
const ERROR_POLL_MS = 5000;

export class DistillationJobsFeed {
  private snapshot = EMPTY_DISTILLATION_JOBS;
  private listeners = new Set<() => void>();
  private scope: string | null = null;
  private revision = 0;
  private pending: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private statuses = new Map<string, DistillationStatus>();
  private initialized = false;
  private mutationPending = false;

  constructor(private readonly deps: JobsFeedDependencies) {}

  getSnapshot = (): JobsSnapshot => this.snapshot;

  setScope = (scope: string | null): void => {
    if (scope === this.scope) return;
    this.scope = scope;
    this.revision++;
    this.pending = undefined;
    clearTimeout(this.timer);
    this.statuses.clear();
    this.initialized = false;
    this.mutationPending = false;
    this.snapshot = EMPTY_DISTILLATION_JOBS;
    this.emit();
    if (scope !== null && this.listeners.size) void this.refresh();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) clearTimeout(this.timer);
    };
  };

  refresh = (): Promise<void> => {
    if (this.scope === null) return Promise.resolve();
    if (this.pending) return this.pending;
    clearTimeout(this.timer);
    const revision = this.revision;
    const task = Promise.resolve().then(() => this.deps.load()).then(jobs => {
      if (revision !== this.revision) return;
      const succeeded = (this.initialized || this.mutationPending) && jobs.some(job => job.status === DistillationStatus.Succeeded
        && this.statuses.get(job.id) !== DistillationStatus.Succeeded);
      this.statuses = new Map(jobs.map(job => [job.id, job.status]));
      this.initialized = true;
      this.mutationPending = false;
      this.snapshot = { jobs, error: '' };
      this.emit();
      if (succeeded) this.deps.onSucceeded();
    }).catch(error => {
      if (revision !== this.revision) return;
      this.snapshot = { ...this.snapshot, error: this.deps.errorMessage(error) };
      this.emit();
    }).finally(() => {
      if (this.pending !== task) return;
      this.pending = undefined;
      if (this.listeners.size && this.scope !== null) {
        const delay = this.snapshot.error ? ERROR_POLL_MS
          : this.snapshot.jobs.some(job => isDistillationActive(job.status)) ? ACTIVE_POLL_MS : IDLE_POLL_MS;
        this.timer = setTimeout(() => { void this.refresh(); }, delay);
      }
    });
    this.pending = task;
    return task;
  };

  refreshAfterMutation = async (): Promise<void> => {
    const scope = this.scope;
    this.mutationPending = true;
    if (this.pending) {
      this.revision++;
      await this.pending;
    }
    if (scope === this.scope) await this.refresh();
  };

  destroy = (): void => {
    this.listeners.clear();
    this.setScope(null);
    clearTimeout(this.timer);
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
