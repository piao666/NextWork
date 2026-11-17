import crypto from 'node:crypto';

import { EvidenceSource } from '../../../shared/agentDistillation/v13';
import type { EvidenceInput } from './evidence';
import { type SourceReference, sourceReferenceChunkSize, sourceReferences } from './sourceReferences';

export const materialReferencePolicy = 'adjacent-material-references-v1';
export interface MaterialReference extends SourceReference {
  segments?: Array<{ reference: SourceReference; offset: number }>;
}

export function materialReferences(sources: EvidenceInput[]): MaterialReference[] {
  const result: MaterialReference[] = [];
  let pending: SourceReference[] = [];
  let length = 0;
  const flush = () => {
    if (pending.length === 1) result.push(pending[0]);
    else if (pending.length > 1) {
      let offset = 0;
      const segments = pending.map(reference => {
        const segment = { reference, offset };
        offset += reference.text.length + 2;
        return segment;
      });
      const text = pending.map(reference => reference.text).join('\n\n');
      const id = `ev_${crypto.createHash('sha256').update(JSON.stringify([materialReferencePolicy, pending.map(reference => reference.id)])).digest('hex').slice(0, 16)}`;
      result.push({ ...pending[0], id, label: `${pending[0].label} … ${pending.at(-1)!.label}`, text, start: 0, end: text.length, segments });
    }
    pending = [];
    length = 0;
  };
  for (const reference of sourceReferences(sources)) {
    const entireParagraph = reference.start === 0 && reference.end === reference.source.text.replace(/\r\n/g, '\n').length;
    if (reference.src !== EvidenceSource.Doc || !reference.source.fileId || !entireParagraph || reference.text.length >= sourceReferenceChunkSize) {
      flush();
      result.push(reference);
      continue;
    }
    if (pending.length && (pending[0].source.fileId !== reference.source.fileId || length + 2 + reference.text.length > sourceReferenceChunkSize)) flush();
    length += (pending.length ? 2 : 0) + reference.text.length;
    pending.push(reference);
  }
  flush();
  return result;
}

export function materialCitationEvidence(reference: MaterialReference, start: number, end: number): EvidenceInput[] {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > reference.text.length || start >= end) {
    throw new Error('Citation must select a non-empty span inside its material reference');
  }
  return (reference.segments ?? [{ reference, offset: 0 }]).flatMap(segment => {
    const begin = Math.max(start, segment.offset) - segment.offset;
    const finish = Math.min(end, segment.offset + segment.reference.text.length) - segment.offset;
    if (begin >= finish) return [];
    const original = segment.reference;
    const text = original.text.slice(begin, finish);
    if (!text.trim()) return [];
    const sourceStart = original.start + begin;
    return [{ ...original.source, label: `${original.label}§${original.source.fileId ?? original.id}:${sourceStart}-${sourceStart + text.length}`, text }];
  });
}
