import { DistillationErrorCode, DistillationLimits, type DocumentBlock, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { readLegacyOfficeStreams } from './legacyOfficeContainer';

const RecordType = {
  Document: 1000, Slide: 1006, SlideAtom: 1007, Notes: 1008, SlidePersist: 1011,
  Drawing: 1036, TextChars: 4000, TextBytes: 4008, SlideList: 4080,
  UserEdit: 4085, CurrentUser: 4086, PersistFull: 6001, PersistIncremental: 6002,
  ClientTextbox: 0xf00d,
} as const;

interface PowerPointRecord {
  type: number;
  version: number;
  instance: number;
  start: number;
  end: number;
}

interface SlideReference {
  persistId: number;
  slideId: number;
  texts: string[];
}

function requireValid(condition: boolean, detail = 'Invalid legacy PowerPoint document'): asserts condition {
  if (!condition) throw new DistillationError(DistillationErrorCode.ParseFailed, detail);
}

export function parseLegacyPowerPoint(buffer: Buffer): ParsedDocument {
  const streams = readLegacyOfficeStreams(buffer, ['PowerPoint Document', 'Current User']);
  const data = streams.get('PowerPoint Document');
  const currentUser = streams.get('Current User');
  requireValid(Boolean(data) && Boolean(currentUser), 'Missing legacy PowerPoint streams');
  requireValid(currentUser!.length >= 28 && currentUser!.readUInt16LE(2) === RecordType.CurrentUser);
  requireValid(currentUser!.readUInt32LE(4) >= 20 && currentUser!.readUInt32LE(4) + 8 <= currentUser!.length);
  requireValid(currentUser!.readUInt32LE(12) !== 0xf3d1c4df, 'Encrypted PowerPoint document; upload an unencrypted copy');
  requireValid(currentUser!.readUInt32LE(12) === 0xe391c05f);
  const content = data!;
  let recordCount = 0;
  const readRecord = (offset: number, limit = content.length): PowerPointRecord => {
    requireValid(offset >= 0 && offset + 8 <= limit && limit <= content.length);
    const end = offset + 8 + content.readUInt32LE(offset + 4);
    requireValid(end <= limit);
    recordCount++;
    if (recordCount > 100000) throw new DistillationError(DistillationErrorCode.TooLarge);
    return { type: content.readUInt16LE(offset + 2), version: content[offset] & 15,
      instance: content.readUInt16LE(offset) >>> 4, start: offset + 8, end };
  };
  const children = (parent: PowerPointRecord): PowerPointRecord[] => {
    const result: PowerPointRecord[] = [];
    let offset = parent.start;
    while (offset < parent.end) {
      const record = readRecord(offset, parent.end);
      result.push(record);
      offset = record.end;
    }
    return result;
  };
  const persistOffsets = new Map<number, number>();
  const edits = new Set<number>();
  let editOffset = currentUser!.readUInt32LE(16);
  let documentId: number | undefined;
  requireValid(editOffset > 0);
  while (editOffset !== 0) {
    requireValid(!edits.has(editOffset));
    edits.add(editOffset);
    const edit = readRecord(editOffset);
    requireValid(edit.type === RecordType.UserEdit && edit.end - edit.start >= 28);
    if (edit.end - edit.start >= 32) {
      requireValid(content.readUInt32LE(edit.start + 28) === 0, 'Encrypted PowerPoint document; upload an unencrypted copy');
    }
    documentId ??= content.readUInt32LE(edit.start + 16);
    const persist = readRecord(content.readUInt32LE(edit.start + 12));
    requireValid(persist.type === RecordType.PersistFull || persist.type === RecordType.PersistIncremental);
    const currentIds = new Set<number>();
    let offset = persist.start;
    while (offset < persist.end) {
      requireValid(offset + 4 <= persist.end);
      const descriptor = content.readUInt32LE(offset);
      const firstId = descriptor & 0xfffff;
      const count = descriptor >>> 20;
      offset += 4;
      requireValid(firstId > 0 && count > 0 && firstId + count <= 0x100000 && offset + count * 4 <= persist.end);
      for (let index = 0; index < count; index++) {
        const persistId = firstId + index;
        requireValid(!currentIds.has(persistId));
        currentIds.add(persistId);
        const position = content.readUInt32LE(offset);
        requireValid(position + 8 <= content.length);
        if (!persistOffsets.has(persistId)) persistOffsets.set(persistId, position);
        offset += 4;
      }
    }
    editOffset = content.readUInt32LE(edit.start + 8);
  }
  const resolveRecord = (persistId: number, type: number): PowerPointRecord => {
    const offset = persistOffsets.get(persistId);
    requireValid(offset !== undefined, 'Missing legacy PowerPoint slide reference');
    const record = readRecord(offset);
    requireValid(record.type === type && record.version === 15);
    return record;
  };
  requireValid(documentId !== undefined);
  const document = resolveRecord(documentId, RecordType.Document);
  let decodedCharacters = 0;
  const textOf = (record: PowerPointRecord): string | undefined => {
    if (record.type !== RecordType.TextChars && record.type !== RecordType.TextBytes) return undefined;
    const unicode = record.type === RecordType.TextChars;
    requireValid(!unicode || (record.end - record.start) % 2 === 0);
    decodedCharacters += (record.end - record.start) / (unicode ? 2 : 1);
    if (decodedCharacters > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
    return content.subarray(record.start, record.end).toString(unicode ? 'utf16le' : 'latin1');
  };
  const references = (list: PowerPointRecord): SlideReference[] => {
    const result: SlideReference[] = [];
    const seen = new Set<number>();
    let reference: SlideReference | undefined;
    for (const record of children(list)) {
      if (record.type === RecordType.SlidePersist) {
        requireValid(record.end - record.start >= 20);
        const persistId = content.readUInt32LE(record.start);
        requireValid(!seen.has(persistId));
        seen.add(persistId);
        reference = { persistId, slideId: content.readUInt32LE(record.start + 12), texts: [] };
        result.push(reference);
      } else {
        const text = textOf(record);
        if (text !== undefined) {
          requireValid(reference !== undefined);
          reference.texts.push(text);
        }
      }
    }
    return result;
  };
  const lists = children(document).filter(record => record.type === RecordType.SlideList);
  const slides = lists.filter(record => record.instance === 0);
  const noteLists = lists.filter(record => record.instance === 2);
  requireValid(slides.length <= 1 && noteLists.length <= 1 && lists.every(record => record.version === 15));
  const notes = new Map<number, SlideReference>();
  for (const reference of noteLists.flatMap(references)) {
    requireValid(!notes.has(reference.slideId));
    notes.set(reference.slideId, reference);
  }
  const drawingTexts = (record: PowerPointRecord, depth = 0): string[] => {
    requireValid(depth <= 64);
    const text = textOf(record);
    if (text !== undefined) return [text];
    if (record.version !== 15 && record.type !== RecordType.Drawing && record.type !== RecordType.ClientTextbox) return [];
    return children(record).flatMap(child => drawingTexts(child, depth + 1));
  };
  const blocks: DocumentBlock[] = [];
  let characters = 0;
  const append = (text: string, locator: string): void => {
    for (const [index, paragraph] of text.split(/\r\n|[\r\n\v]/).entries()) {
      const cleaned = paragraph.replace(/\u0000/g, '').trim();
      if (!cleaned) continue;
      characters += cleaned.length;
      if (characters > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
      blocks.push({ id: `block-${blocks.length + 1}`, locator: `${locator} paragraph ${index + 1}`, text: cleaned });
    }
  };
  const appendSheet = (reference: SlideReference, record: PowerPointRecord, locator: string): void => {
    const outlineCounts = new Map<string, number>();
    reference.texts.forEach((text, index) => {
      append(text, `${locator} outline ${index + 1}`);
      outlineCounts.set(text, (outlineCounts.get(text) ?? 0) + 1);
    });
    drawingTexts(record).forEach((text, index) => {
      const repeated = outlineCounts.get(text) ?? 0;
      if (repeated) outlineCounts.set(text, repeated - 1);
      else append(text, `${locator} shape ${index + 1}`);
    });
  };
  for (const [index, reference] of slides.flatMap(references).entries()) {
    const slide = resolveRecord(reference.persistId, RecordType.Slide);
    appendSheet(reference, slide, `slide ${index + 1}`);
    const slideAtom = children(slide).find(record => record.type === RecordType.SlideAtom);
    if (!slideAtom) continue;
    requireValid(slideAtom.end - slideAtom.start >= 24);
    const notesId = content.readUInt32LE(slideAtom.start + 16);
    if (!notesId) continue;
    const note = notes.get(notesId);
    requireValid(note !== undefined, 'Missing legacy PowerPoint notes reference');
    appendSheet(note, resolveRecord(note.persistId, RecordType.Notes), `slide ${index + 1} notes`);
  }
  return { blocks };
}
