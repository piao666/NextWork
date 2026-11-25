import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError, TruncatedModelOutputError } from '../errors';

export function isRecoverableReviewError(error: unknown): boolean {
  return error instanceof TruncatedModelOutputError || error instanceof DistillationError
    && (error.code === DistillationErrorCode.InvalidOutput || error.code === DistillationErrorCode.ReviewInvalid || error.code === DistillationErrorCode.TooLarge);
}

export function inspectIndexedReview<Entry extends { index: number }>(
  entries: unknown[], indexes: number[], validate: (entry: unknown) => Entry,
): { accepted: Entry[]; pending: number[]; errors: string[] } {
  const expected = new Set(indexes);
  const grouped = new Map<number, unknown[]>();
  const errors: string[] = [];
  for (const entry of entries) {
    const index = entry && typeof entry === 'object' && 'index' in entry ? entry.index : undefined;
    if (typeof index !== 'number' || !expected.has(index)) {
      errors.push('Report contains an unrequested or missing index; only the issued indexes can be reviewed');
      continue;
    }
    grouped.set(index, [...(grouped.get(index) ?? []), entry]);
  }
  const accepted: Entry[] = [];
  const pending: number[] = [];
  for (const index of indexes) {
    try {
      const candidates = grouped.get(index);
      if (!candidates?.length) throw new Error('Missing review entry');
      const results = candidates.map(validate);
      if (results.some(result => JSON.stringify(result) !== JSON.stringify(results[0]))) throw new Error('Contradictory duplicate review entries');
      accepted.push(results[0]);
    } catch (error) {
      pending.push(index);
      errors.push(`Learning ${index}: ${error instanceof Error ? error.message : 'Invalid review entry'}`);
    }
  }
  return { accepted, pending, errors };
}

export async function recoverIndexedReview<Entry extends { index: number }>(options: {
  count: number; signal: AbortSignal; initial?: unknown[];
  request: (indexes: number[], isolated: boolean) => Promise<unknown[]>;
  validate: (entry: unknown) => Entry;
  save: (entries: Entry[]) => void;
  feedback: (detail: string) => void;
}): Promise<Entry[]> {
  const indexes = Array.from({ length: options.count }, (_, index) => index);
  const retained = new Map(inspectIndexedReview(options.initial ?? [], indexes, options.validate).accepted.map(entry => [entry.index, entry]));
  const snapshot = () => [...retained.values()].sort((left, right) => left.index - right.index);
  let requests = 0;
  const visit = async (requested: number[], isolated = false): Promise<void> => {
    checkCancelled(options.signal);
    if (!requested.length) return;
    requests += 1;
    if (requests > options.count * 3 + 1) throw new DistillationError(DistillationErrorCode.ReviewInvalid,
      'Coverage recovery exhausted its bounded request budget; verified entries are retained and no unverified fact is approved');
    let pending = requested;
    let failure: unknown;
    try {
      const entries = await options.request(requested, isolated);
      checkCancelled(options.signal);
      const result = inspectIndexedReview(entries, requested, options.validate);
      for (const entry of result.accepted) retained.set(entry.index, entry);
      if (result.accepted.length) options.save(snapshot());
      pending = result.pending;
      if (result.errors.length) options.feedback(`retained=${retained.size}/${options.count}; pending=${pending.join(',') || 'none'}; ${result.errors.join('; ')}`);
      if (!pending.length) return;
      failure = new DistillationError(DistillationErrorCode.ReviewInvalid, result.errors.join('; ').slice(0, 1200));
    } catch (error) {
      checkCancelled(options.signal);
      if (!isRecoverableReviewError(error)) throw error;
      failure = error;
    }
    if (isolated) throw failure;
    if (pending.length === 1) return visit(pending, true);
    if (pending.length < requested.length) return visit(pending);
    const middle = Math.ceil(pending.length / 2);
    await visit(pending.slice(0, middle));
    await visit(pending.slice(middle));
  };
  await visit(indexes.filter(index => !retained.has(index)));
  checkCancelled(options.signal);
  return snapshot();
}
