// Skill refresh state types describe change notifications emitted by runtime reloads.
type SkillsChangeEvent = {
  workspaceDir?: string;
  reason: "watch" | "watch-targets" | "manual" | "remote-node" | "config-change" | "workshop";
  changedPath?: string;
};

const listeners = new Set<(event: SkillsChangeEvent) => void>();
const workspaceVersions = new Map<string, number>();
const INITIAL_SKILLS_SNAPSHOT_VERSION = Date.now();
let globalVersion = INITIAL_SKILLS_SNAPSHOT_VERSION;
// Monotonic counter advanced by every invalidation (workspace-scoped or global).
// The shared-source skill record cache in workspace-skill-loader.ts keys off this
// generation so a fleet of agent workspaces reuses one disk scan per change
// instead of re-reading every shared skill directory per workspace. 2026-11-10
// incident: ~250 distilled twins each resolved their own workspace, the
// 64-entry caches thrashed, and one fleet iteration froze the gateway event
// loop for 3.5 minutes — a 19:00 cron tick only fired at 19:03.
let skillsChangeGeneration = 0;
let listenerErrorHandler: ((err: unknown) => void) | undefined;

export function getSkillsChangeGeneration(): number {
  return skillsChangeGeneration;
}

function bumpVersion(current: number): number {
  const now = Date.now();
  return now <= current ? current + 1 : now;
}

function emit(event: SkillsChangeEvent) {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      listenerErrorHandler?.(err);
    }
  }
}

export function setSkillsChangeListenerErrorHandler(handler?: (err: unknown) => void): void {
  listenerErrorHandler = handler;
}

export function registerSkillsChangeListener(listener: (event: SkillsChangeEvent) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function bumpSkillsSnapshotVersion(params?: {
  workspaceDir?: string;
  reason?: SkillsChangeEvent["reason"];
  changedPath?: string;
}): number {
  const reason = params?.reason ?? "manual";
  const changedPath = params?.changedPath;
  skillsChangeGeneration += 1;
  if (params?.workspaceDir) {
    const current = Math.max(globalVersion, workspaceVersions.get(params.workspaceDir) ?? 0);
    const next = bumpVersion(current);
    workspaceVersions.set(params.workspaceDir, next);
    emit({ workspaceDir: params.workspaceDir, reason, changedPath });
    return next;
  }
  globalVersion = bumpVersion(globalVersion);
  emit({ reason, changedPath });
  return globalVersion;
}

export function getSkillsSnapshotVersion(workspaceDir?: string): number {
  if (!workspaceDir) {
    return globalVersion;
  }
  const local = workspaceVersions.get(workspaceDir) ?? 0;
  return Math.max(globalVersion, local);
}

export function clearSkillsSnapshotVersionForWorkspace(workspaceDir: string): void {
  const local = workspaceVersions.get(workspaceDir);
  if (typeof local === "number" && local > globalVersion) {
    // Keep pending workspace invalidation visible after dropping the workspace
    // key; otherwise teardown can hide a skill change from cached snapshots.
    globalVersion = local;
  }
  workspaceVersions.delete(workspaceDir);
}

export function shouldRefreshSnapshotForVersion(
  cachedVersion?: number,
  nextVersion?: number,
): boolean {
  const cached = typeof cachedVersion === "number" ? cachedVersion : 0;
  const next = typeof nextVersion === "number" ? nextVersion : 0;
  return next === 0 ? cached > 0 : cached < next;
}

export function resetSkillsRefreshStateForTest(): void {
  listeners.clear();
  workspaceVersions.clear();
  globalVersion = INITIAL_SKILLS_SNAPSHOT_VERSION;
  skillsChangeGeneration = 0;
  listenerErrorHandler = undefined;
}
