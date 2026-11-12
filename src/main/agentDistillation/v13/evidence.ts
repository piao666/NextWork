import { EvidenceConfidence, EvidenceSource, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { splitDerivation, validateDerivation, withDerivation } from '../v133/derivation';
import { evidenceLocations, matchEvidenceQuote, normalizeEvidenceLineEndings } from './evidenceLocations';
import { referenceIds, resolveSourceReferences, sourceReferences } from './sourceReferences';

export interface EvidenceInput { label: string; text: string; src: string; fileId?: string }
export interface EvidenceQuote { source: EvidenceInput; quote: string }

export function evidenceQuotes(evidence: string, sources: EvidenceInput[]): EvidenceQuote[] {
  evidence = splitDerivation(evidence).basis;
  const references = resolveSourceReferences(evidence, sources);
  if (references) return references.map(reference => ({ source: reference.source, quote: reference.text }));
  const locations = evidenceLocations(sources);
  const match = (part: string): EvidenceQuote | undefined => {
    const matches = locations.flatMap(item => {
      const prefix = `${item.label}：`;
      if (!part.startsWith(prefix)) return [];
      const quote = normalizeEvidenceLineEndings(part.slice(prefix.length).trim());
      const literal = quote ? matchEvidenceQuote(item.text, quote) : undefined;
      return literal ? [{ source: item.source, quote: literal }] : [];
    });
    if (new Set(matches.map(item => item.source)).size > 1) throw new Error('Ambiguous evidence location; use the exact paragraph label of one source');
    return matches[0];
  };
  const entire = match(evidence);
  if (entire) return [entire];
  const labels = [...new Set(locations.map(location => location.label))].sort((first, second) => second.length - first.length)
    .map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const separator = new RegExp(`[｜|](?:另见[:：])?\\s*(?=(?:${labels.join('|')})：)`, 'u');
  return evidence.split(separator).map(part => {
    const found = match(part.trim());
    if (!found) {
      const label = locations.find(location => part.trim().startsWith(`${location.label}：`))?.label;
      const quote = label ? normalizeEvidenceLineEndings(part.trim().slice(label.length + 1).trim()) : '';
      const alternatives = quote ? sources.filter(source => matchEvidenceQuote(normalizeEvidenceLineEndings(source.text), quote)) : [];
      const hint = alternatives.length
        ? ` Exact quote exists under: ${[...new Set(alternatives.map(source => `${source.label} (src=${source.src})`))].slice(0, 3).join(', ')}; correct the label and src, not the quote.`
        : ' Use the supplied label and one continuous literal quote; do not merge sentences, omit words with ellipses, or change punctuation.';
      throw new Error(`Evidence does not match an input source: ${part.slice(0, 180)}.${hint}`);
    }
    return found;
  });
}

export function normalizeExtractionEvidence<Value>(value: Value, sources: EvidenceInput[]): Value {
  const errors: string[] = [];
  const visit = (item: unknown, location: string): unknown => {
    if (Array.isArray(item)) return item.map((entry, index) => visit(entry, `${location}[${index}]`));
    if (!item || typeof item !== 'object') return item;
    const derived = 'evidence' in item && typeof item.evidence === 'string' ? splitDerivation(item.evidence).kind : undefined;
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => {
      if (key === 'confidence' && derived) return [key, EvidenceConfidence.Medium];
      const entryPath = location ? `${location}.${key}` : key;
      if (key !== 'evidence' || typeof entry !== 'string') return [key, visit(entry, entryPath)];
      try {
        const { kind, basis } = splitDerivation(entry);
        const ids = referenceIds(basis);
        if (ids) {
          resolveSourceReferences(basis, sources);
          return [key, withDerivation(kind, ids.join('｜'))];
        }
        return [key, withDerivation(kind, evidenceQuotes(entry, sources).map(quote => `${quote.source.label}：${quote.quote}`).join('｜另见：'))];
      } catch (error) {
        if (errors.length < 6) errors.push(`${entryPath}: ${error instanceof Error ? error.message : 'Invalid evidence'}`);
        return [key, entry];
      }
    }));
  };
  const result = visit(value, '') as Value;
  if (errors.length) throw new Error(errors.join('\n'));
  return result;
}

export function evidenceSources(evidence: string, sources: EvidenceInput[]): EvidenceInput[] {
  return evidenceQuotes(evidence, sources).map(item => item.source);
}

export function compactEvidenceReferences<Value>(value: Value, sources: EvidenceInput[]): Value {
  const catalog = sourceReferences(sources);
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => {
      if (key !== 'evidence' || typeof entry !== 'string') return [key, visit(entry)];
      const { kind, basis } = splitDerivation(entry);
      const references = referenceIds(basis);
      if (references) { resolveSourceReferences(basis, sources); return [key, withDerivation(kind, references.join('｜'))]; }
      const ids = evidenceQuotes(entry, sources).flatMap(quote => {
        const start = quote.source.text.replace(/\r\n/g, '\n').indexOf(quote.quote);
        return catalog.filter(reference => reference.source === quote.source && reference.start < start + quote.quote.length && reference.end > start).map(reference => reference.id);
      });
      return [key, withDerivation(kind, [...new Set(ids)].join('｜'))];
    }));
  };
  return visit(value) as Value;
}

export function validateExtractionEvidence(value: unknown, sources: EvidenceInput[], root = '', allowDerivations = false): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateExtractionEvidence(item, sources, `${root}[${index}]`, allowDerivations));
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.evidence === 'string') {
    const matches = evidenceSources(record.evidence, sources);
    validateDerivation(record, root, matches, allowDerivations);
    if (record.src && record.src !== matches[0].src) throw new Error(`Evidence source mismatch at ${root}`);
    if (matches.some(match => match.src === EvidenceSource.Account) && !root.startsWith('user.')) {
      throw new Error(`Account evidence is only allowed in USER; invalid reference at ${root}. Use the matching document evidence for this business field, not account facts.`);
    }
    if (matches.some(match => match.src === EvidenceSource.Platform) && (root !== 'user.observed' || record.value !== matches[0].text)) {
      throw new Error(`Platform evidence is only allowed for observation date; invalid reference at ${root}.`);
    }
  }
  for (const [key, item] of Object.entries(record)) validateExtractionEvidence(item, sources, root ? `${root}.${key}` : key, allowDerivations);
}

export function validateExtractionReferences(extraction: ExtractionV13, allowTaskAliases = false): void {
  const ids = new Set(extraction.skills.map(skill => skill.id));
  if (ids.size !== extraction.skills.length) throw new Error('Duplicate skill IDs');
  for (const skill of extraction.skills) {
    const numbers = skill.steps.map(step => step.no);
    if (new Set(numbers).size !== numbers.length) throw new Error('Duplicate step numbers');
  }
  for (const task of extraction.agents.mission.tasks) {
    if (task.skill_id && !ids.has(task.skill_id)) throw new Error('Unknown mission skill ID');
    if (!task.skill_id && !task.evidence) throw new Error('Unmapped task requires evidence');
    if (!allowTaskAliases && task.skill_id && task.name !== extraction.skills.find(skill => skill.id === task.skill_id)?.name?.value) throw new Error('Task name must match the skill catalog');
  }
  if (extraction.agents.routing.some(route => route.skill_id && !ids.has(route.skill_id))) throw new Error('Unknown routing skill ID');
}
