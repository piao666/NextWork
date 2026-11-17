import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { splitDerivation } from '../v133/derivation';
import { locatePath } from './decisions';
import type { EvidenceInput } from './evidence';
import type { LongLearning } from './longExperience';
import type { LongCoverageCheckpoint } from './longExperienceReview';
import { bindReferenceFact, type ReferenceFactBinding, validReferenceBinding } from './referenceFacts';
import { referenceIds, sourceReferences } from './sourceReferences';

export const factLedgerPolicy = 'source-bound-facts-v1';
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonical(item)])) : value;
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
type EvidenceField = Record<string, unknown> & { evidence: string };
export interface FactFieldBinding { path: string; bucket: string; scope: string; value: EvidenceField }
export interface GroundedFact {
  id: string; text: string; evidence: string[]; sources: EvidenceInput[]; summaries?: string[];
  reference?: ReferenceFactBinding;
  binding?: { status: 'covered' | 'superseded'; reason: string; fields: FactFieldBinding[];
    evidence?: Array<{ id: string; quote: string }> };
}
export interface FactLedger { policy: typeof factLedgerPolicy; facts: Record<string, GroundedFact> }

export function registerFacts(ledger: FactLedger, learnings: LongLearning[]): string[] {
  const ids = new Set<string>();
  for (const learning of learnings) {
    const sources = [...learning.evidence].sort((left, right) => digest(left).localeCompare(digest(right)));
    const id = `fact_${digest(sources).slice(0, 24)}`;
    const existing = ledger.facts[id];
    if (!existing) ledger.facts[id] = { id, text: learning.text, summaries: [learning.text], sources,
      evidence: [...new Set(sourceReferences(sources).map(source => source.id))] };
    else {
      existing.summaries ??= [existing.text];
      if (!existing.summaries.includes(learning.text)) {
        existing.summaries.push(learning.text);
        existing.text = existing.summaries.join('\n');
        delete existing.binding;
        delete existing.reference;
      }
    }
    ids.add(id);
  }
  return [...ids];
}

export function factFields(candidate: ExtractionV13): FactFieldBinding[] {
  const fields: FactFieldBinding[] = [];
  const visit = (value: unknown, path: string) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach((item, index) => visit(item, `${path}[${index}]`)); return; }
    const record = value as Record<string, unknown>;
    if (typeof record.evidence === 'string') {
      const skillMatch = /^skills\[(\d+)\]\.(.+)$/.exec(path);
      const skill = skillMatch ? candidate.skills[Number(skillMatch[1])] : undefined;
      const local = skillMatch ? skillMatch[2] : path;
      const bucket = `${skill?.id ?? 'profile'}:${local.startsWith('notes[') ? local.replace(/\[\d+\]/g, '[]') : local}`;
      fields.push({ path, bucket, scope: digest(skill ? [skill.id, skill.scope] : [path.split('.')[0]]),
        value: structuredClone(record) as EvidenceField });
      return;
    }
    for (const [key, item] of Object.entries(record)) visit(item, path ? `${path}.${key}` : key);
  };
  visit(candidate, '');
  return fields;
}

function preservesField(original: FactFieldBinding, candidate: FactFieldBinding): boolean {
  if (original.bucket !== candidate.bucket || original.scope !== candidate.scope) return false;
  if (isDeepStrictEqual(original.value, candidate.value)) return true;
  if (!original.bucket.endsWith(':notes[]')) return false;
  const before = original.value;
  const after = candidate.value;
  if (typeof before.value !== 'string' || typeof after.value !== 'string' || !before.value.trim()
    || before.src !== after.src || before.confidence !== after.confidence) return false;
  const previousBasis = splitDerivation(before.evidence);
  const nextBasis = splitDerivation(after.evidence);
  const references = referenceIds(previousBasis.basis);
  const retained = new Set(referenceIds(nextBasis.basis));
  return previousBasis.kind === nextBasis.kind && Boolean(references?.every(id => retained.has(id)))
    && `\n\n${after.value}\n\n`.includes(`\n\n${before.value}\n\n`);
}

export function rebaseFactBindings(ledger: FactLedger, candidate: ExtractionV13): string[] {
  const fields = factFields(candidate);
  const unresolved: string[] = [];
  for (const fact of Object.values(ledger.facts)) {
    if (validReferenceBinding(fact, candidate)) continue;
    delete fact.reference;
    if (!fact.binding?.fields.length) { unresolved.push(fact.id); continue; }
    const mapped = fact.binding.fields.map(binding => {
      const matching = fields.find(field => preservesField(binding, field));
      return matching ? { ...binding, path: matching.path } : undefined;
    });
    if (mapped.some(field => !field)) { delete fact.binding; unresolved.push(fact.id); }
    else fact.binding.fields = mapped as FactFieldBinding[];
  }
  return unresolved;
}

export function bindFactReview(ledger: FactLedger, ids: string[], candidate: ExtractionV13, review: LongCoverageCheckpoint, archive: EvidenceInput[] = []): void {
  const fields = new Map(factFields(candidate).map(field => [field.path, field]));
  for (const entry of review.result.coverage) {
    const fact = ledger.facts[ids[entry.index]];
    if (!fact) throw new Error('Review refers to an unknown source-bound fact');
    if (entry.factId && entry.factId !== fact.id) throw new Error('Review fact ID does not match its source-bound index');
    if (entry.status === 'reference') {
      fact.reference = bindReferenceFact(fact, entry.skillId!, candidate, archive);
      delete fact.binding;
      continue;
    }
    delete fact.reference;
    if (entry.status !== 'covered' && entry.status !== 'superseded') { delete fact.binding; continue; }
    const locations = entry.paths.map(path => fields.get(path));
    if (!locations.length || locations.some(field => !field)) throw new Error('Fact coverage must bind actual evidence-bearing clauses, not a whole array');
    fact.binding = { status: entry.status, reason: entry.reason, evidence: entry.evidence,
      fields: structuredClone(locations) as FactFieldBinding[] };
  }
}

const terms = (text: string): Set<string> => {
  const tokens = text.toLowerCase().match(/[a-z0-9_-]+|[\u3400-\u9fff]{2,}/g) ?? [];
  return new Set(tokens.flatMap(token => /^[\u3400-\u9fff]+$/.test(token)
    ? Array.from({ length: token.length - 1 }, (_, index) => token.slice(index, index + 2)) : [token]));
};

export function factReviewCatalog(candidate: ExtractionV13, facts: GroundedFact[], expanded = false) {
  const fields = factFields(candidate);
  const evidence = new Set(facts.flatMap(fact => fact.evidence));
  const vocabulary = terms(facts.map(fact => `${fact.text}\n${fact.sources.map(source => source.text).join('\n')}`).join('\n'));
  const ranked = fields.map(field => {
    const text = String(field.value.value ?? field.value.action ?? field.value.text ?? '');
    const score = [...terms(text)].filter(term => vocabulary.has(term)).length;
    const cited = referenceIds(splitDerivation(field.value.evidence).basis)?.some(id => evidence.has(id));
    return { field, score, cited };
  });
  const nearest = new Set([...ranked].sort((left, right) => right.score - left.score).slice(0, 12).filter(entry => entry.score > 0).map(entry => entry.field.path));
  const selected = ranked.filter(entry => expanded || entry.cited || nearest.has(entry.field.path) || !entry.field.path.startsWith('skills['));
  const paths = new Map<string, string>();
  const clauses = selected.map(({ field }) => {
    const id = `field_${digest([field.bucket, field.path, field.value]).slice(0, 16)}`;
    paths.set(id, field.path);
    return { _coverageField: id, location: field.path, ...field.value };
  });
  return { paths, candidate: { clauses, role: candidate.agents.mission,
    skillScopes: candidate.skills.map(skill => ({ id: skill.id, name: skill.name, scope: skill.scope })),
    view: expanded ? 'complete-clause-catalog' : 'source-and-text-selected-clause-catalog' } };
}

export function assertFactLedger(ledger: FactLedger, candidate: ExtractionV13): void {
  if (ledger.policy !== factLedgerPolicy) throw new Error('Unsupported fact ledger policy');
  const missing = rebaseFactBindings(ledger, candidate);
  if (missing.length) throw new Error(`Unbound source facts: ${missing.join(', ')}`);
  for (const fact of Object.values(ledger.facts)) {
    if (validReferenceBinding(fact, candidate)) continue;
    for (const field of fact.binding!.fields) locatePath(candidate, field.path);
  }
}
