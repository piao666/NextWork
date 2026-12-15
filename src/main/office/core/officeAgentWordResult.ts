import type { OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import {
type WordAgentRevision,   WordAgentTool, type WordEditOutcome, WordEditOutcomeStatus, type WordRevisionConflict,
} from '../../../shared/office/word/wordAgent';
import {
  CLIENT_EDIT_OUTCOME_STATUSES, isWordEditSuccess, normalizeClientEditOutcome, summarizeWordEditOutcomes,
} from '../../../shared/office/word/wordEditOutcomes';

export interface VerifiedOfficeAgentResult {
  result: OfficeAgentToolResult;
  /** Whether the reply matches the renderer's tool-result contract. Invalid replies never count as confirmed. */
  valid: boolean;
}

const invalidResult = (editorName: string): OfficeAgentToolResult => ({
  content: [{ type: 'text', text: `The ${editorName} editor returned an invalid result.` }], isError: true,
});

export function isOfficeAgentToolResult(value: unknown): value is OfficeAgentToolResult {
  const result = value as OfficeAgentToolResult | null;
  return !!result && typeof result === 'object' && Array.isArray(result.content)
    && result.content.every(block => block && block.type === 'text' && typeof block.text === 'string');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeConflict(value: unknown): WordRevisionConflict | undefined {
  if (!isRecord(value) || value.reason !== 'pending-revision' || !Array.isArray(value.revisions)) return undefined;
  const revisions: WordAgentRevision[] = [];
  for (const revision of value.revisions) {
    if (!isRecord(revision) || typeof revision.id !== 'string' || typeof revision.type !== 'string'
      || typeof revision.author !== 'string' || typeof revision.date !== 'string') return undefined;
    revisions.push({ id: revision.id, type: revision.type, author: revision.author, date: revision.date });
  }
  return { reason: 'pending-revision', revisions };
}

function verifyOutcome(value: unknown, index: number): WordEditOutcome | undefined {
  if (!isRecord(value)) return undefined;
  const origin = value.origin;
  if (!isRecord(origin) || origin.list !== 0 || origin.index !== index) return undefined;
  const rawStatus = typeof value.status === 'string' ? value.status : '';
  const normalized = normalizeClientEditOutcome({
    origin: { list: 0, index },
    status: rawStatus as WordEditOutcomeStatus,
  });
  if (!CLIENT_EDIT_OUTCOME_STATUSES.has(rawStatus)) {
    // The renderer cannot report `unknown`; only the main-process timeout path synthesizes it.
    return { origin: { list: 0, index }, status: normalized.status, ...(normalized.error ? { error: normalized.error } : {}) };
  }
  const outcome: WordEditOutcome = { origin: { list: 0, index }, status: normalized.status };
  if (typeof value.reason === 'string') outcome.reason = value.reason;
  if (typeof value.error === 'string') outcome.error = value.error;
  if (typeof value.matches === 'number' && Number.isInteger(value.matches) && value.matches >= 0) outcome.matches = value.matches;
  const conflict = sanitizeConflict(value.conflict);
  if (conflict) outcome.conflict = conflict;
  return outcome;
}

/**
 * Validate the renderer's tool result in the main process. Word edit outcomes are rebuilt and counted
 * here from the per-edit statuses; renderer-supplied counts (applied, proposed, unknown, changed) are
 * never trusted. Malformed word_edit replies become an error result and do not count as confirmation.
 */
export function verifyOfficeAgentToolResult(
  tool: string, expectedEditCount: number, value: unknown, editorName: string,
): VerifiedOfficeAgentResult {
  if (!isOfficeAgentToolResult(value)) return { result: invalidResult(editorName), valid: false };
  if (tool !== WordAgentTool.Edit) return { result: value, valid: true };
  if (value.isError !== undefined && typeof value.isError !== 'boolean') {
    return { result: invalidResult(editorName), valid: false };
  }
  if (value.content.length !== 1) return { result: invalidResult(editorName), valid: false };
  const text = value.content[0].text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Refusals that happen before a structured result is available are plain text, and always errors.
    if (value.isError === true && text.trim().length > 0) return { result: value, valid: true };
    return { result: invalidResult(editorName), valid: false };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.outcomes)) return { result: invalidResult(editorName), valid: false };
  const rawOutcomes = parsed.outcomes as unknown[];
  if (rawOutcomes.length === 0) {
    // A preflight refusal may report no per-edit outcomes, but only as an error.
    if (value.isError !== true) return { result: invalidResult(editorName), valid: false };
  } else if (rawOutcomes.length !== expectedEditCount) {
    return { result: invalidResult(editorName), valid: false };
  }
  const outcomes: WordEditOutcome[] = [];
  for (let index = 0; index < rawOutcomes.length; index++) {
    const outcome = verifyOutcome(rawOutcomes[index], index);
    if (!outcome) return { result: invalidResult(editorName), valid: false };
    outcomes.push(outcome);
  }
  const summary = summarizeWordEditOutcomes(outcomes);
  const payload: Record<string, unknown> = {
    total: summary.total, applied: summary.applied, proposed: summary.proposed,
    unconfirmed: summary.unconfirmed, failed: summary.failed,
    changed: summary.applied + summary.proposed > 0,
  };
  if (typeof parsed.revision === 'number' && Number.isInteger(parsed.revision) && parsed.revision >= 0) payload.revision = parsed.revision;
  if (typeof parsed.commits === 'number' && Number.isInteger(parsed.commits) && parsed.commits >= 0) payload.commits = parsed.commits;
  if (Array.isArray(parsed.paragraphs)) {
    payload.paragraphs = parsed.paragraphs.flatMap(paragraph =>
      isRecord(paragraph) && typeof paragraph.id === 'string' && typeof paragraph.text === 'string'
        ? [{ id: paragraph.id, text: paragraph.text }] : []);
  }
  if (Array.isArray(parsed.warnings)) payload.warnings = parsed.warnings.filter(warning => typeof warning === 'string');
  if (Array.isArray(parsed.createdRevisionIds)) {
    payload.createdRevisionIds = parsed.createdRevisionIds.filter(id => typeof id === 'string');
  }
  if (typeof parsed.saved === 'boolean') payload.saved = parsed.saved;
  if (typeof parsed.saveProblem === 'string') payload.saveProblem = parsed.saveProblem;
  if (typeof parsed.error === 'string') payload.error = parsed.error;
  if (typeof parsed.message === 'string') payload.message = parsed.message;
  payload.outcomes = outcomes;
  const isError = value.isError === true || outcomes.length === 0 || outcomes.some(outcome => !isWordEditSuccess(outcome));
  const result: OfficeAgentToolResult = {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
  return { result, valid: true };
}
