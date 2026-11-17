import { matchLongExperienceQuote } from './longExperienceCitations';
import type { SourceReference } from './sourceReferences';

export function normalizeBatchCitations(value: unknown, references: SourceReference[], sourceIdsOnly = false): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const catalog = new Map(references.map(source => [source.id, source]));
  const expand = (entry: unknown, quoted: boolean): unknown[] => {
    if (quoted && sourceIdsOnly && typeof entry === 'string') {
      const source = catalog.get(entry);
      if (!source) throw new Error('Unknown citation source ID; choose an exact ID from the current catalog');
      return [{ id: source.id, quote: source.text }];
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [entry];
    const citation = entry as Record<string, unknown>;
    if (quoted && sourceIdsOnly && typeof citation.id === 'string' && citation.quote === undefined) {
      const source = catalog.get(citation.id);
      if (!source) throw new Error('Unknown citation source ID; choose an exact ID from the current catalog');
      return [{ ...citation, quote: source.text }];
    }
    if (!Array.isArray(citation.id)) return [entry];
    const ids = citation.id;
    if (!ids.length || ids.some(id => typeof id !== 'string' || !catalog.has(id)) || new Set(ids).size !== ids.length) {
      throw new Error('Grouped source IDs must be nonempty, unique and selected from this request catalog');
    }
    if (!quoted) return ids.map(id => ({ ...citation, id }));
    if (sourceIdsOnly && citation.quote === undefined) return ids.map(id => ({ ...citation, id, quote: catalog.get(id)!.text }));
    if (typeof citation.quote !== 'string') return [entry];
    const selected = ids.map(id => catalog.get(id)!);
    if (selected.every(source => matchLongExperienceQuote(source.text, citation.quote as string))) {
      return ids.map(id => ({ ...citation, id }));
    }
    const positions = selected.map(source => references.indexOf(source));
    const consecutive = positions.every((position, index) => !index || position === positions[index - 1] + 1);
    if (consecutive && selected[0].source.fileId && selected.every(source => source.source.fileId === selected[0].source.fileId)
      && citation.quote.replace(/\r\n/g, '\n').trim() === selected.map(source => source.text).join('\n').trim()) {
      return selected.map(source => ({ ...citation, id: source.id, quote: source.text }));
    }
    throw new Error(`Grouped citation ${ids.join(', ')} does not quote every selected source exactly. Return separate {id,quote} objects with a continuous quote from each source. Do not concatenate paraphrases or insert ellipses.`);
  };
  return { ...record,
    ...(Array.isArray(record.items) ? { items: record.items.map(item => item && typeof item === 'object' && Array.isArray(item.evidence)
      ? { ...item, evidence: item.evidence.flatMap((entry: unknown) => expand(entry, true)) } : item) } : {}),
    ...(Array.isArray(record.ignored) ? { ignored: record.ignored.flatMap(entry => expand(entry, false)) } : {}),
  };
}
