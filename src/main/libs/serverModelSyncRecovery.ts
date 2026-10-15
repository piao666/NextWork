import { OpenClawProviderId } from '../../shared/providers/constants';

export function hasCompleteServerModelDefaults(config: {
  agents?: { defaults?: { models?: Record<string, unknown> } };
}, modelIds: readonly string[]): boolean {
  const defaults = config.agents?.defaults?.models;
  if (defaults === undefined) return true;
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return false;
  if (Object.keys(defaults).length === 0) return true;
  return modelIds.map(id => id.trim()).filter(Boolean).every(id => (
    Object.prototype.hasOwnProperty.call(defaults, `${OpenClawProviderId.LobsteraiServer}/${id}`)
  ));
}

export interface ServerModelSyncRequest {
  modelIds: string[];
  force: boolean;
}

interface PendingSync extends ServerModelSyncRequest {
  scope: string;
}

export class ServerModelSyncRecovery {
  private pending: PendingSync | null = null;
  private running = false;
  private scheduled = false;
  private disposed = false;
  private generation = 0;

  constructor(private readonly options: {
    getScope: () => string | null;
    isBlocked: () => boolean;
    needsSync: (request: ServerModelSyncRequest) => boolean;
    sync: (request: ServerModelSyncRequest, isCurrent: () => boolean) => Promise<void>;
    onError: (error: unknown) => void;
  }) {}

  request(request: ServerModelSyncRequest): void {
    if (this.disposed) return;
    const scope = this.options.getScope();
    if (scope === null) return;
    this.pending = {
      modelIds: [...request.modelIds],
      force: request.force || (this.pending?.scope === scope && this.pending.force),
      scope,
    };
    this.notifyReady();
  }

  notifyReady(): void {
    if (this.disposed || this.running || this.scheduled || !this.pending) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.drain();
    });
  }

  cancel(): void {
    this.generation++;
    this.pending = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private async drain(): Promise<void> {
    if (this.disposed || this.running || !this.pending) return;
    this.running = true;
    let attempted = false;
    try {
      const request = this.pending;
      if (request.scope !== this.options.getScope()) {
        this.pending = null;
        return;
      }
      if (this.options.isBlocked()) return;
      this.pending = null;
      attempted = true;
      const generation = this.generation;
      const isCurrent = () => !this.disposed && generation === this.generation
        && request.scope === this.options.getScope();
      if (this.options.needsSync(request)) await this.options.sync(request, isCurrent);
    } catch (error) {
      this.options.onError(error);
    } finally {
      this.running = false;
      if (attempted) this.notifyReady();
    }
  }
}
