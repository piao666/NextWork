import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';

export function removeExactDuplicates(extraction: ExtractionV13): ExtractionV13 {
  const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second)));
  });
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const seen = new Set<string>();
      return value.map(visit).filter(item => {
        if (!item || typeof item !== 'object' || !('evidence' in item)) return true;
        const key = canonical(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    return value;
  };
  return visit(extraction) as ExtractionV13;
}
