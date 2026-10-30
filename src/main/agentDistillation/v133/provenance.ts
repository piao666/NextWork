import { EvidenceConfidence } from '../../../shared/agentDistillation/v13';
import type { DerivationKind } from '../../../shared/agentDistillation/v133';
import { compactEvidenceReferences, type EvidenceInput } from '../v13/evidence';
import { referenceIds } from '../v13/sourceReferences';
import { splitDerivation, withDerivation } from './derivation';

export function restoreDerivationProvenance<Value>(candidate: Value, baseline: unknown, sources: EvidenceInput[]): Value {
  const known = new Map<string, Set<DerivationKind>>();
  const keyOf = (record: Record<string, unknown>, root: string): string | undefined => {
    const content = record.value ?? record.action ?? record.text ?? record.name;
    if (typeof content !== 'string' || typeof record.evidence !== 'string') return;
    const compact = compactEvidenceReferences({ evidence: record.evidence }, sources);
    const ids = referenceIds(splitDerivation(compact.evidence).basis);
    return ids?.length ? JSON.stringify([root, content, ids.sort()]) : undefined;
  };
  const collect = (item: unknown, root: string): void => {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(child => collect(child, root)); return; }
    const record = item as Record<string, unknown>;
    const kind = typeof record.evidence === 'string' ? splitDerivation(record.evidence).kind : undefined;
    const key = kind && keyOf(record, root);
    if (kind && key) { const kinds = known.get(key) ?? new Set<DerivationKind>(); kinds.add(kind); known.set(key, kinds); }
    for (const [field, child] of Object.entries(record)) collect(child, root || field);
  };
  collect(baseline, '');
  const restore = (item: unknown, root: string): unknown => {
    if (!item || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map(child => restore(child, root));
    const record = item as Record<string, unknown>;
    const result = Object.fromEntries(Object.entries(record).map(([field, child]) => [field, restore(child, root || field)]));
    if (typeof record.evidence === 'string' && !splitDerivation(record.evidence).kind) {
      const key = keyOf(record, root);
      const kinds = key ? known.get(key) : undefined;
      if (kinds?.size === 1) {
        result.evidence = withDerivation([...kinds][0], record.evidence);
        if ('confidence' in record) result.confidence = EvidenceConfidence.Medium;
      }
    }
    return result;
  };
  return restore(candidate, '') as Value;
}
