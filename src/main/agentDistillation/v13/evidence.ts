import { EvidenceSource, type ExtractionV13 } from '../../../shared/agentDistillation/v13';

export interface EvidenceInput { label: string; text: string; src: string; fileId?: string }
export interface EvidenceQuote { source: EvidenceInput; quote: string }

export function evidenceQuotes(evidence: string, sources: EvidenceInput[]): EvidenceQuote[] {
  const match = (part: string): EvidenceQuote | undefined => {
    const source = sources.find(item => {
      const prefix = `${item.label}：`;
      return part.startsWith(prefix) && part.slice(prefix.length).trim().length > 0 && item.text.includes(part.slice(prefix.length).trim());
    });
    return source ? { source, quote: part.slice(source.label.length + 1).trim() } : undefined;
  };
  const entire = match(evidence);
  if (entire) return [entire];
  const labels = [...new Set(sources.map(source => source.label))].sort((first, second) => second.length - first.length)
    .map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const separator = new RegExp(`[｜|](?:另见[:：])?\\s*(?=(?:${labels.join('|')})：)`, 'u');
  return evidence.split(separator).map(part => {
    const found = match(part.trim());
    if (!found) throw new Error(`Evidence does not match an input source: ${part.slice(0, 100)}`);
    return found;
  });
}

export function evidenceSources(evidence: string, sources: EvidenceInput[]): EvidenceInput[] {
  return evidenceQuotes(evidence, sources).map(item => item.source);
}

export function validateExtractionEvidence(value: unknown, sources: EvidenceInput[], root = ''): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateExtractionEvidence(item, sources, `${root}[${index}]`));
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.evidence === 'string') {
    const matches = evidenceSources(record.evidence, sources);
    if (record.src && record.src !== matches[0].src) throw new Error(`Evidence source mismatch at ${root}`);
    if (matches.some(match => match.src === EvidenceSource.Account) && !root.startsWith('user.')) throw new Error('Account evidence is only allowed in USER');
    if (matches.some(match => match.src === EvidenceSource.Platform) && (root !== 'user.observed' || record.value !== matches[0].text)) throw new Error('Platform evidence is only allowed for observation date');
  }
  for (const [key, item] of Object.entries(record)) validateExtractionEvidence(item, sources, root ? `${root}.${key}` : key);
}

export function validateExtractionReferences(extraction: ExtractionV13): void {
  const ids = new Set(extraction.skills.map(skill => skill.id));
  if (ids.size !== extraction.skills.length) throw new Error('Duplicate skill IDs');
  for (const skill of extraction.skills) {
    const numbers = skill.steps.map(step => step.no);
    if (new Set(numbers).size !== numbers.length) throw new Error('Duplicate step numbers');
  }
  for (const task of extraction.agents.mission.tasks) {
    if (task.skill_id && !ids.has(task.skill_id)) throw new Error('Unknown mission skill ID');
    if (!task.skill_id && !task.evidence) throw new Error('Unmapped task requires evidence');
    if (task.skill_id && task.name !== extraction.skills.find(skill => skill.id === task.skill_id)?.name?.value) throw new Error('Task name must match the skill catalog');
  }
  if (extraction.agents.routing.some(route => route.skill_id && !ids.has(route.skill_id))) throw new Error('Unknown routing skill ID');
}
