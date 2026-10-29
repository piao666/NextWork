const DISTILLATION_DISMISSED_KEY = 'distillation.dismissedJobs.v1';

export function readDistillationDismissals(storage: Pick<Storage, 'getItem'> = window.sessionStorage): Set<string> {
  const raw = storage.getItem(DISTILLATION_DISMISSED_KEY);
  if (!raw) return new Set();
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some(id => typeof id !== 'string')) {
    throw new Error('Invalid dismissed distillation records');
  }
  return new Set(parsed);
}

export function dismissDistillationJob(id: string, storage: Pick<Storage, 'getItem' | 'setItem'> = window.sessionStorage): Set<string> {
  const dismissed = readDistillationDismissals(storage);
  dismissed.add(id);
  storage.setItem(DISTILLATION_DISMISSED_KEY, JSON.stringify([...dismissed]));
  return dismissed;
}
