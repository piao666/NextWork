import { type WordEditOutcome, WordEditOutcomeStatus } from './wordAgent';

const APPLIED = new Set<string>([WordEditOutcomeStatus.Applied, WordEditOutcomeStatus.AppliedUnmanaged]);
const SUCCESS = new Set<string>([...APPLIED, WordEditOutcomeStatus.Proposed]);

/** Whether an edit reached the document (directly or as a pending revision). */
export function isWordEditSuccess(outcome: WordEditOutcome): boolean {
  return SUCCESS.has(outcome.status);
}

/** Whether an edit was actually written to the document (not merely proposed for review). */
export function isWordEditApplied(outcome: WordEditOutcome): boolean {
  return APPLIED.has(outcome.status);
}

export interface WordEditOutcomeSummary {
  total: number;
  applied: number;
  proposed: number;
  unconfirmed: number;
  failed: number;
}

/** Counts for the apply payload. `proposed` and `unknown` are never counted as failed. */
export function summarizeWordEditOutcomes(outcomes: readonly WordEditOutcome[]): WordEditOutcomeSummary {
  let applied = 0;
  let proposed = 0;
  let unconfirmed = 0;
  for (const outcome of outcomes) {
    if (APPLIED.has(outcome.status)) applied++;
    else if (outcome.status === WordEditOutcomeStatus.Proposed) proposed++;
    else if (outcome.status === WordEditOutcomeStatus.Unknown) unconfirmed++;
  }
  return { total: outcomes.length, applied, proposed, unconfirmed, failed: outcomes.length - applied - proposed - unconfirmed };
}

// Keep the status object as the single source for the accepted client statuses.
export const CLIENT_EDIT_OUTCOME_STATUSES = new Set<string>([
  WordEditOutcomeStatus.Applied, WordEditOutcomeStatus.AppliedUnmanaged, WordEditOutcomeStatus.Proposed,
  WordEditOutcomeStatus.NotFound, WordEditOutcomeStatus.Ambiguous, WordEditOutcomeStatus.Skipped, WordEditOutcomeStatus.Error,
]);

/** A renderer can never claim `unknown`; only the main-process timeout sentinel may synthesize it. */
export function normalizeClientEditOutcome(outcome: WordEditOutcome): WordEditOutcome {
  if (!CLIENT_EDIT_OUTCOME_STATUSES.has(outcome.status)) {
    return { origin: outcome.origin, status: WordEditOutcomeStatus.Error, error: 'The Word editor did not report a result for this edit.' };
  }
  return outcome;
}
