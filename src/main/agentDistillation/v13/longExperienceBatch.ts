import crypto from 'node:crypto';

import { z } from 'zod';

import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { DistillationError } from '../errors';
import { normalizeBatchCitations } from './batchCitations';
import type { EvidenceInput } from './evidence';
import { matchLongExperienceQuote } from './longExperienceCitations';
import { materialCitationEvidence, type MaterialReference } from './materialReferences';
import { validationErrorDetail } from './validationFeedback';

const itemSchema = z.object({ text: z.string().min(1).max(2000).refine(text => Boolean(text.trim())),
  evidence: z.array(z.object({ id: z.string().min(1), quote: z.string().min(1).max(1480) }).strict()).min(1).max(12) }).strict();
const ignoredSchema = z.object({ id: z.string().min(1), reason: z.string().trim().min(1).max(500) }).strict();
const envelopeSchema = z.object({ items: z.array(z.unknown()).max(80), ignored: z.array(z.unknown()).max(200), overflow: z.boolean() }).strict();
export const batchSchema = z.object({ items: z.array(itemSchema), ignored: z.array(ignoredSchema), overflow: z.boolean() }).strict();
export type BatchResult = z.infer<typeof batchSchema>;
export interface LongLearning { id: string; text: string; evidence: EvidenceInput[] }
export interface BatchInspection { result: BatchResult; pending: string[]; feedback: string }
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unique = <Item>(items: Item[]): Item[] => [...new Map(items.map(item => [JSON.stringify(item), item])).values()];

export function validateBatch(result: BatchResult, references: MaterialReference[], complete = true): LongLearning[] {
  if (result.overflow) throw new DistillationError(DistillationErrorCode.TooLarge, 'Batch output needs a smaller input');
  const catalog = new Map(references.map(reference => [reference.id, reference]));
  const covered = new Set<string>();
  const learnings = result.items.map(item => {
    const evidence = unique(item.evidence.flatMap(citation => {
      const reference = catalog.get(citation.id);
      if (!reference) throw new Error(`Unknown citation source ID ${citation.id}; select an exact supplied ID`);
      const matched = matchLongExperienceQuote(reference.text, citation.quote);
      if (!matched) throw new Error(`Citation ${reference.id} must quote one non-empty continuous span of that source, preserving numbers and conditions`);
      citation.quote = matched.text;
      covered.add(citation.id);
      return materialCitationEvidence(reference, matched.start, matched.start + citation.quote.length);
    }));
    return { id: digest([item.text, evidence]), text: item.text, evidence };
  });
  for (const ignored of result.ignored) {
    ignoredSchema.parse(ignored);
    if (!catalog.has(ignored.id) || covered.has(ignored.id)) throw new Error(`Invalid or conflicting ignored source ID ${ignored.id}`);
    covered.add(ignored.id);
  }
  const missing = [...catalog.keys()].filter(id => !covered.has(id));
  if (complete && missing.length) throw new Error(`Unaccounted source IDs: ${missing.join(', ')}. Extract supported facts or provide a specific irrelevance reason for each`);
  return learnings;
}

export function mergeBatchResults(previous: BatchResult, next: BatchResult): BatchResult {
  const items = unique([...previous.items, ...next.items]);
  const learned = new Set(items.flatMap(item => item.evidence.map(citation => citation.id)));
  const ignored = new Map<string, BatchResult['ignored'][number]>();
  for (const entry of [...previous.ignored, ...next.ignored]) if (!learned.has(entry.id) && !ignored.has(entry.id)) ignored.set(entry.id, entry);
  return { items, ignored: [...ignored.values()], overflow: false };
}

export function inspectBatch(value: unknown, references: MaterialReference[], sourceIdsOnly: boolean): BatchInspection {
  const envelope = envelopeSchema.parse(value);
  if (envelope.overflow) throw new DistillationError(DistillationErrorCode.TooLarge, 'Batch output needs a smaller input');
  const catalog = new Set(references.map(reference => reference.id));
  let result: BatchResult = { items: [], ignored: [], overflow: false };
  const blocked = new Set<string>();
  const errors: string[] = [];
  const reject = (entry: unknown, error: unknown, location: string, ignoredEntry = false) => {
    const object = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    const rawIds = Array.isArray(object.evidence) ? object.evidence.flatMap(citation => typeof citation === 'string' ? [citation]
      : citation && typeof citation === 'object' && 'id' in citation ? [citation.id].flat() : []) : [object.id].flat();
    const known = rawIds.length > 0 && rawIds.every(id => typeof id === 'string' && catalog.has(id));
    const ids = known ? rawIds as string[] : [...catalog];
    if (!ignoredEntry || !known) for (const id of ids) blocked.add(id);
    errors.push(`${location}: ${validationErrorDetail(error)}`);
  };
  for (const [index, entry] of envelope.items.entries()) {
    try {
      const parsed = batchSchema.parse(normalizeBatchCitations({ items: [entry], ignored: [], overflow: false }, references, sourceIdsOnly));
      validateBatch(parsed, references, false);
      result.items.push(...parsed.items);
    } catch (error) { reject(entry, error, `items[${index}]`); }
  }
  const learned = new Set(result.items.flatMap(item => item.evidence.map(citation => citation.id)));
  for (const [index, entry] of envelope.ignored.entries()) {
    try {
      const normalized = normalizeBatchCitations({ items: [], ignored: [entry], overflow: false }, references) as { ignored: unknown[] };
      for (const candidate of normalized.ignored) {
        if (candidate && typeof candidate === 'object' && 'id' in candidate && typeof candidate.id === 'string' && learned.has(candidate.id)) continue;
        const ignored = ignoredSchema.parse(candidate);
        if (!catalog.has(ignored.id)) throw new Error(`Unknown ignored source ID ${ignored.id}`);
        result.ignored.push(ignored);
      }
    } catch (error) { reject(entry, error, `ignored[${index}]`, true); }
  }
  result = mergeBatchResults({ items: [], ignored: [], overflow: false }, result);
  const covered = new Set([...learned, ...result.ignored.map(entry => entry.id)]);
  const missing = [...catalog].filter(id => !covered.has(id));
  const pending = [...catalog].filter(id => blocked.has(id) || !covered.has(id));
  const feedback = [missing.length ? `Missing source IDs: ${missing.join(', ')}. Extract their supported facts; never mark missing material irrelevant just to pass.` : '',
    ...errors, pending.length ? 'Reprocess the supplied sources completely. Already validated facts are retained separately. Use only the current source IDs; correct unsupported references instead of inventing IDs.' : ''].filter(Boolean).join('\n');
  return { result, pending, feedback };
}
