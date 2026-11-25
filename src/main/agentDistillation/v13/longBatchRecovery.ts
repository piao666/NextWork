import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { V13Limits } from '../../../shared/agentDistillation/v13';
import { checkCancelled, DistillationError, TruncatedModelOutputError } from '../errors';
import { type BatchInspection, type BatchResult, batchSchema, mergeBatchResults, validateBatch } from './longExperienceBatch';
import type { MaterialReference } from './materialReferences';

export interface LongBatchRecoveryState {
  version: 1;
  result: BatchResult;
  pending: Array<{ ids: string[]; feedback?: string }>;
}

export async function recoverLongBatch(options: {
  references: MaterialReference[]; state?: LongBatchRecoveryState; signal: AbortSignal;
  request: (references: MaterialReference[], feedback?: string) => Promise<BatchInspection>;
  save: (state: LongBatchRecoveryState) => void;
  report: (detail: string, attempt: number) => void;
}): Promise<BatchResult> {
  checkCancelled(options.signal);
  const catalog = new Map(options.references.map(reference => [reference.id, reference]));
  const state = options.state ?? { version: 1, result: { items: [], ignored: [], overflow: false }, pending: [{ ids: [...catalog.keys()] }] };
  try {
    if (state.version !== 1) throw new Error('Unknown recovery version');
    batchSchema.parse(state.result);
    validateBatch(state.result, options.references, false);
    const pending = state.pending.flatMap(group => {
      if (!Array.isArray(group.ids) || !group.ids.length || group.ids.some(id => !catalog.has(id))) throw new Error('Invalid pending source IDs');
      if (group.feedback !== undefined && typeof group.feedback !== 'string') throw new Error('Invalid recovery feedback');
      return group.ids;
    });
    if (new Set(pending).size !== pending.length) throw new Error('Duplicate pending source IDs');
    const covered = new Set([...pending, ...state.result.items.flatMap(item => item.evidence.map(citation => citation.id)), ...state.result.ignored.map(entry => entry.id)]);
    if (covered.size !== catalog.size) throw new Error('Recovery state lost a source');
  } catch (error) { throw new DistillationError(DistillationErrorCode.SourceMismatch, 'Invalid source recovery checkpoint', error); }
  const persist = () => { checkCancelled(options.signal); options.save(state); };
  let attempts = 0;
  while (state.pending.length) {
    checkCancelled(options.signal);
    const current = state.pending[0];
    const references = current.ids.map(id => catalog.get(id)!);
    const attempt = attempts + 1;
    let capacityFailure = false;
    try {
      const inspected = await options.request(references, current.feedback);
      checkCancelled(options.signal);
      const previouslyLearned = new Set(state.result.items.flatMap(item => item.evidence.map(citation => citation.id)));
      const contradictory = inspected.result.ignored.filter(entry => previouslyLearned.has(entry.id));
      if (contradictory.length) {
        inspected.pending = [...new Set([...inspected.pending, ...contradictory.map(entry => entry.id)])];
        inspected.feedback += '\nSources with retained supported facts cannot be reclassified as irrelevant. Extract their supported content and correct the unresolved entries.';
      }
      state.result = mergeBatchResults(state.result, inspected.result);
      if (!inspected.pending.length) {
        state.pending.shift();
        attempts = 0;
        persist();
        continue;
      }
      attempts = inspected.pending.length < current.ids.length ? 0 : attempts + 1;
      current.ids = inspected.pending;
      current.feedback = inspected.feedback.slice(0, 2500);
      options.report(`Source recovery: pending=${current.ids.join(', ')}\n${current.feedback}`, attempt);
    } catch (error) {
      checkCancelled(options.signal);
      capacityFailure = error instanceof TruncatedModelOutputError || error instanceof DistillationError && error.code === DistillationErrorCode.TooLarge;
      if (!capacityFailure && !(error instanceof DistillationError && error.code === DistillationErrorCode.InvalidOutput)) throw error;
      current.feedback = error instanceof Error ? error.message : String(error);
      attempts += 1;
    }
    persist();
    if (!capacityFailure && attempts < V13Limits.Attempts) continue;
    if (current.ids.length < 2) throw new DistillationError(capacityFailure ? DistillationErrorCode.MaterialTooDense : DistillationErrorCode.InvalidOutput,
      `Source ${current.ids[0]} remains unresolved after bounded recovery; validated results retained, no source skipped. ${current.feedback}`);
    const middle = Math.ceil(current.ids.length / 2);
    const feedback = 'The larger group could not be fully validated. Process only this smaller source catalog, using its current IDs. Account for every source with supported facts or a specific irrelevance reason; do not invent facts or skip sources.';
    state.pending.splice(0, 1, { ids: current.ids.slice(0, middle), feedback }, { ids: current.ids.slice(middle), feedback });
    options.report(`Source recovery split: ${current.ids.length} sources into ${middle}+${current.ids.length - middle}; validated results retained`, attempts);
    attempts = 0;
    persist();
  }
  validateBatch(state.result, options.references);
  return state.result;
}
