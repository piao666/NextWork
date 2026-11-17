import { EvidenceConfidence } from '../../../shared/agentDistillation/v13';
import { DerivationKind } from '../../../shared/agentDistillation/v133';
import { splitDerivation, withDerivation } from './derivation';

const reference = '(?:ref_\\d+|ev_[a-f0-9]{16})';
const prefix = new RegExp(`^\\s*(${Object.values(DerivationKind).join('|')})[｜|]\\s*依据[:：]\\s*(${reference}(?:[｜|,，;；\\s]+${reference})*)\\s*[:：]\\s*([\\s\\S]+)$`);
const separator = /[｜|,，;；\s]+/u;
const contentFields = new Set(['value', 'action', 'text', 'name']);
const evidenceText = (value: unknown): string | undefined => typeof value === 'string' ? value
  : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.join('｜') : undefined;

export function rewriteContentProvenance(value: string, mapping: Map<string, string>): string {
  const match = prefix.exec(value);
  if (!match) return value;
  return `${withDerivation(match[1] as DerivationKind, match[2].split(separator).map(id => mapping.get(id) ?? id).join('｜'))}：${match[3]}`;
}

export function hasTemporaryContentProvenance(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasTemporaryContentProvenance);
  const record = value as Record<string, unknown>;
  return Object.entries(record).some(([key, child]) => {
    const match = evidenceText(record.evidence) !== undefined && contentFields.has(key) && typeof child === 'string' && prefix.exec(child);
    return Boolean(match && /\bref_\d+\b/.test(match[2])) || hasTemporaryContentProvenance(child);
  });
}

export function normalizeContentProvenance<Value>(value: Value): Value {
  const visit = (item: unknown, path: string): unknown => {
    if (!item || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map((child, index) => visit(child, `${path}/${index}`));
    const record = item as Record<string, unknown>;
    const result = Object.fromEntries(Object.entries(record).map(([key, child]) => [key, visit(child, `${path}/${key}`)]));
    let evidence = evidenceText(record.evidence);
    if (evidence === undefined) return result;
    for (const key of contentFields) {
      const match = typeof record[key] === 'string' && prefix.exec(record[key]);
      if (!match) continue;
      const declared = splitDerivation(evidence);
      const inlineIds = [...new Set(match[2].split(separator))].sort();
      const evidenceIds = [...new Set(declared.basis.trim().split(separator))].sort();
      if (inlineIds.some(id => !/^ev_[a-f0-9]{16}$/.test(id)) || JSON.stringify(inlineIds) !== JSON.stringify(evidenceIds)
        || declared.kind && declared.kind !== match[1]) {
        throw new Error(`${path}/${key}: Derivation metadata conflicts with evidence. Recheck the actual sources; put only the supported content here and its derivation kind and matching source IDs in evidence. Do not remove business conditions.`);
      }
      result[key] = match[3];
      evidence = withDerivation(match[1] as DerivationKind, declared.basis);
      result.evidence = evidence;
      if ('confidence' in record) result.confidence = EvidenceConfidence.Medium;
    }
    return result;
  };
  return visit(value, '') as Value;
}
